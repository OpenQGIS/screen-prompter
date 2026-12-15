import Foundation
import AVFoundation
import Speech

public typealias SpeechResultCallback = @convention(c) (UnsafePointer<CChar>, Bool) -> Void
public typealias SpeechStatusCallback = @convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>) -> Void

private final class SpeechEngine {
    static let shared = SpeechEngine()

    private let queue = DispatchQueue(label: "com.screenprompter.speech")
    private let audioEngine = AVAudioEngine()
    private var speechRecognizer: SFSpeechRecognizer?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var restartTimer: DispatchSourceTimer?

    private var isListening = false
    private var currentLocale = "zh-CN"
    private var onResult: SpeechResultCallback?
    private var onStatus: SpeechStatusCallback?

    private func emitStatus(_ state: String, _ message: String = "") {
        guard let cb = onStatus else { return }
        state.withCString { sPtr in
            message.withCString { mPtr in
                cb(sPtr, mPtr)
            }
        }
    }

    private func emitResult(_ text: String, _ isFinal: Bool) {
        guard let cb = onResult else { return }
        text.withCString { tPtr in
            cb(tPtr, isFinal)
        }
    }

    func start(locale: String, onResult: SpeechResultCallback?, onStatus: SpeechStatusCallback?) {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.teardownSession()
            self.currentLocale = locale.isEmpty ? "zh-CN" : locale
            self.onResult = onResult
            self.onStatus = onStatus
            self.isListening = true

            self.emitStatus("requesting", "正在请求语音识别与麦克风权限...")

            SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
                guard let self = self else { return }
                self.queue.async {
                    guard self.isListening else { return }
                    guard authStatus == .authorized else {
                        self.isListening = false
                        self.emitStatus("error", "未授予语音识别权限，请在「系统设置 → 隐私与安全性 → 语音识别」中允许本应用")
                        return
                    }

                    AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                        guard let self = self else { return }
                        self.queue.async {
                            guard self.isListening else { return }
                            guard granted else {
                                self.isListening = false
                                self.emitStatus("error", "未授予麦克风权限，请在「系统设置 → 隐私与安全性 → 麦克风」中允许本应用")
                                return
                            }
                            self.beginRecognitionSession()
                        }
                    }
                }
            }
        }
    }

    func stop() {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.isListening = false
            self.teardownSession()
            self.emitStatus("stopped", "")
        }
    }

    private func beginRecognitionSession() {
        teardownSession()
        guard isListening else { return }

        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: currentLocale)) else {
            isListening = false
            emitStatus("error", "当前系统不支持所选语言识别：\(currentLocale)")
            return
        }

        guard recognizer.isAvailable else {
            isListening = false
            emitStatus("error", "系统语音识别服务当前不可用，请检查网络或系统听写设置")
            return
        }

        speechRecognizer = recognizer

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if #available(macOS 13.0, *) {
            request.addsPunctuation = false
        }
        recognitionRequest = request

        let inputNode = audioEngine.inputNode
        let recordingFormat = inputNode.outputFormat(forBus: 0)
        guard recordingFormat.sampleRate > 0 && recordingFormat.channelCount > 0 else {
            isListening = false
            emitStatus("error", "未检测到可用的麦克风输入设备")
            return
        }

        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { [weak self] buffer, _ in
            self?.recognitionRequest?.append(buffer)
        }

        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            isListening = false
            teardownSession()
            emitStatus("error", "无法启动麦克风录音：\(error.localizedDescription)")
            return
        }

        emitStatus("listening", "正在聆听（\(currentLocale)）")

        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self = self else { return }
            self.queue.async {
                guard self.isListening else { return }
                if let result = result {
                    let text = result.bestTranscription.formattedString
                    if !text.isEmpty {
                        self.emitResult(text, result.isFinal)
                    }
                    if result.isFinal {
                        self.beginRecognitionSession()
                        return
                    }
                }
                if let error = error {
                    // Apple cancels tasks on restart or silence timeout; seamlessly restart if still listening
                    let nsErr = error as NSError
                    let isBenignCancel = nsErr.code == 216 || nsErr.code == 1110 || nsErr.code == 203
                    if isBenignCancel && self.isListening {
                        self.queue.asyncAfter(deadline: .now() + 0.15) {
                            if self.isListening {
                                self.beginRecognitionSession()
                            }
                        }
                    } else if self.isListening {
                        self.emitStatus("error", "语音识别中断：\(error.localizedDescription)")
                        self.isListening = false
                        self.teardownSession()
                    }
                }
            }
        }

        // Apple limits single SFSpeechRecognitionTask sessions to ~60s; refresh cleanly at 50s
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 50.0)
        timer.setEventHandler { [weak self] in
            guard let self = self, self.isListening else { return }
            self.beginRecognitionSession()
        }
        timer.resume()
        restartTimer = timer
    }

    private func teardownSession() {
        restartTimer?.cancel()
        restartTimer = nil

        if audioEngine.isRunning {
            audioEngine.stop()
        }
        audioEngine.inputNode.removeTap(onBus: 0)

        recognitionRequest?.endAudio()
        recognitionRequest = nil

        recognitionTask?.cancel()
        recognitionTask = nil
    }
}

@_cdecl("speech_start")
public func speech_start(
    localePtr: UnsafePointer<CChar>?,
    onResult: SpeechResultCallback?,
    onStatus: SpeechStatusCallback?
) {
    let locale = localePtr.map { String(cString: $0) } ?? "zh-CN"
    SpeechEngine.shared.start(locale: locale, onResult: onResult, onStatus: onStatus)
}

@_cdecl("speech_stop")
public func speech_stop() {
    SpeechEngine.shared.stop()
}

@_cdecl("speech_is_available")
public func speech_is_available() -> Bool {
    return true
}
