import Foundation
import AVFoundation
import Speech

public typealias SpeechResultCallback = @convention(c) (UnsafePointer<CChar>, Bool) -> Void
public typealias SpeechStatusCallback = @convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>) -> Void

private func trimSilenceSamples(samples: [Float], sampleRate: Int) -> [Float] {
    guard !samples.isEmpty else { return [] }
    let threshold: Float = 0.012
    let pad = Int(Double(sampleRate) * 0.14)

    var firstIdx = 0
    while firstIdx < samples.count && abs(samples[firstIdx]) < threshold {
        firstIdx += 1
    }
    var lastIdx = samples.count - 1
    while lastIdx > firstIdx && abs(samples[lastIdx]) < threshold {
        lastIdx -= 1
    }
    if firstIdx >= lastIdx {
        return []
    }
    let start = max(0, firstIdx - pad)
    let end = min(samples.count - 1, lastIdx + pad)
    return Array(samples[start...end])
}

private func writeWav16BitMonoFile(samples: [Float], sampleRate: UInt32, to path: String) throws {
    let url = URL(fileURLWithPath: path)
    try FileManager.default.createDirectory(
        at: url.deletingLastPathComponent(),
        withIntermediateDirectories: true
    )

    var peak: Float = 0
    for s in samples {
        let a = abs(s)
        if a > peak { peak = a }
    }
    let gain: Float = peak > 0.95 ? (0.92 / peak) : 1.0

    let numChannels: UInt16 = 1
    let bitsPerSample: UInt16 = 16
    let byteRate: UInt32 = sampleRate * UInt32(numChannels) * UInt32(bitsPerSample / 8)
    let blockAlign: UInt16 = numChannels * (bitsPerSample / 8)
    let dataSize: UInt32 = UInt32(samples.count * 2)
    let riffSize: UInt32 = 36 + dataSize

    var data = Data(capacity: Int(44 + dataSize))
    func appendLE<T: FixedWidthInteger>(_ v: T) {
        var le = v.littleEndian
        withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
    }

    data.append(contentsOf: "RIFF".utf8)
    appendLE(riffSize)
    data.append(contentsOf: "WAVE".utf8)
    data.append(contentsOf: "fmt ".utf8)
    appendLE(UInt32(16))
    appendLE(UInt16(1)) // PCM
    appendLE(numChannels)
    appendLE(sampleRate)
    appendLE(byteRate)
    appendLE(blockAlign)
    appendLE(bitsPerSample)
    data.append(contentsOf: "data".utf8)
    appendLE(dataSize)

    for s in samples {
        let clamped = max(-1.0, min(1.0, s * gain))
        let intVal = Int16(clamped * 32767.0)
        appendLE(intVal)
    }

    try data.write(to: url, options: .atomic)
}

private final class SpeechEngine {
    static let shared = SpeechEngine()

    private let queue = DispatchQueue(label: "com.screenprompter.speech")
    private let audioEngine = AVAudioEngine()
    private var speechRecognizer: SFSpeechRecognizer?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var restartTimer: DispatchSourceTimer?

    private var isListening = false
    private var sessionId: UInt64 = 0
    private var currentLocale = "zh-CN"
    private var onResult: SpeechResultCallback?
    private var onStatus: SpeechStatusCallback?

    // Rolling 24kHz mono PCM buffer for passive daily voice sample collection
    private let captureSampleRate: Double = 24000.0
    private let maxCaptureSamples: Int = 24000 * 24
    private var captureTargetFormat: AVAudioFormat?
    private var captureConverter: AVAudioConverter?
    private var captureInputFormat: AVAudioFormat?
    private var capturedSamples: [Float] = []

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

        sessionId &+= 1
        let activeSessionId = sessionId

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

        if let outFmt = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: captureSampleRate,
            channels: 1,
            interleaved: false
        ), let conv = AVAudioConverter(from: recordingFormat, to: outFmt) {
            self.captureTargetFormat = outFmt
            self.captureConverter = conv
            self.captureInputFormat = recordingFormat
        } else {
            self.captureTargetFormat = nil
            self.captureConverter = nil
            self.captureInputFormat = nil
        }

        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { [weak self] buffer, _ in
            request.append(buffer)
            self?.appendCaptureBuffer(buffer)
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
                guard self.isListening && self.sessionId == activeSessionId else { return }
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
                    if isBenignCancel && self.isListening && self.sessionId == activeSessionId {
                        self.queue.asyncAfter(deadline: .now() + 0.15) {
                            if self.isListening && self.sessionId == activeSessionId {
                                self.beginRecognitionSession()
                            }
                        }
                    } else if self.isListening && self.sessionId == activeSessionId {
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
            guard let self = self, self.isListening, self.sessionId == activeSessionId else { return }
            self.beginRecognitionSession()
        }
        timer.resume()
        restartTimer = timer
    }

    private func appendCaptureBuffer(_ buffer: AVAudioPCMBuffer) {
        // Copy buffer data quickly before dispatching to serial queue
        guard let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else {
            return
        }
        copy.frameLength = buffer.frameLength
        let channels = Int(buffer.format.channelCount)
        if let src = buffer.floatChannelData, let dst = copy.floatChannelData {
            for ch in 0..<channels {
                memcpy(dst[ch], src[ch], Int(buffer.frameLength) * MemoryLayout<Float>.size)
            }
        } else {
            return
        }

        queue.async { [weak self] in
            guard let self = self, self.isListening,
                  let inFmt = self.captureInputFormat,
                  let outFmt = self.captureTargetFormat,
                  let conv = self.captureConverter else { return }

            let ratio = outFmt.sampleRate / inFmt.sampleRate
            let outFrames = AVAudioFrameCount(Double(copy.frameLength) * ratio) + 64
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: outFmt, frameCapacity: outFrames) else { return }

            var provided = false
            var convError: NSError?
            conv.convert(to: outBuf, error: &convError) { _, outStatus in
                if provided {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                provided = true
                outStatus.pointee = .haveData
                return copy
            }

            guard convError == nil, outBuf.frameLength > 0,
                  let channelData = outBuf.floatChannelData?[0] else { return }

            let count = Int(outBuf.frameLength)
            self.capturedSamples.append(contentsOf: UnsafeBufferPointer(start: channelData, count: count))
            if self.capturedSamples.count > self.maxCaptureSamples {
                let overflow = self.capturedSamples.count - self.maxCaptureSamples
                self.capturedSamples.removeFirst(overflow)
            }
        }
    }

    func resetCaptureBuffer() {
        queue.async { [weak self] in
            self?.capturedSamples.removeAll(keepingCapacity: true)
        }
    }

    func exportCaptureWav(to path: String, minDurationSec: Double) -> (Double, UInt8)? {
        return queue.sync {
            let snapshot = self.capturedSamples
            self.capturedSamples.removeAll(keepingCapacity: true)

            let trimmed = trimSilenceSamples(samples: snapshot, sampleRate: Int(self.captureSampleRate))
            let durationSec = Double(trimmed.count) / self.captureSampleRate
            guard durationSec >= minDurationSec && durationSec <= 22.0 else {
                return nil
            }

            // Compute voice quality metrics: RMS loudness, clipping ratio, active speech ratio
            var sumSq: Double = 0
            var clippedCount = 0
            var activeCount = 0
            for s in trimmed {
                let a = abs(s)
                sumSq += Double(s * s)
                if a >= 0.98 { clippedCount += 1 }
                if a >= 0.015 { activeCount += 1 }
            }
            let n = Double(max(trimmed.count, 1))
            let rms = sqrt(sumSq / n)
            let clipRatio = Double(clippedCount) / n
            let speechRatio = Double(activeCount) / n

            // Reject too-quiet or mostly-silent clips
            guard rms >= 0.014 && speechRatio >= 0.30 else {
                return nil
            }

            // Score 0..100: duration sweetness (40) + loudness (30) + speech density (20) + cleanliness (10)
            let durScore: Double
            if durationSec >= 7.0 && durationSec <= 14.0 {
                durScore = 40.0
            } else if durationSec < 7.0 {
                durScore = max(18.0, 40.0 - (7.0 - durationSec) * 7.0)
            } else {
                durScore = max(20.0, 40.0 - (durationSec - 14.0) * 3.0)
            }

            let rmsScore: Double
            if rms >= 0.04 && rms <= 0.22 {
                rmsScore = 30.0
            } else if rms < 0.04 {
                rmsScore = max(10.0, (rms / 0.04) * 30.0)
            } else {
                rmsScore = max(15.0, 30.0 - (rms - 0.22) * 40.0)
            }

            let densityScore = min(20.0, (speechRatio / 0.72) * 20.0)
            let cleanScore = max(0.0, 10.0 - clipRatio * 400.0)
            let totalScore = UInt8(min(99, max(50, Int((durScore + rmsScore + densityScore + cleanScore).rounded()))))

            do {
                try writeWav16BitMonoFile(samples: trimmed, sampleRate: UInt32(self.captureSampleRate), to: path)
                return (durationSec, totalScore)
            } catch {
                return nil
            }
        }
    }

    private func teardownSession() {
        sessionId &+= 1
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

        captureConverter = nil
        captureTargetFormat = nil
        captureInputFormat = nil
    }
}

@_cdecl("speech_reset_capture_buffer")
public func speech_reset_capture_buffer() {
    SpeechEngine.shared.resetCaptureBuffer()
}

@_cdecl("speech_export_capture_wav")
public func speech_export_capture_wav(
    outputPathPtr: UnsafePointer<CChar>?,
    minDurationSec: Double,
    outDurationPtr: UnsafeMutablePointer<Double>?,
    outQualityPtr: UnsafeMutablePointer<UInt8>?
) -> Bool {
    guard let ptr = outputPathPtr else { return false }
    let path = String(cString: ptr)
    if let (dur, quality) = SpeechEngine.shared.exportCaptureWav(to: path, minDurationSec: minDurationSec) {
        outDurationPtr?.pointee = dur
        outQualityPtr?.pointee = quality
        return true
    }
    return false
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

// MARK: - Native Voice Enrollment Recorder (24kHz 16-bit Mono PCM WAV)

public typealias VoiceLevelCallback = @convention(c) (Float) -> Void
public typealias VoiceStatusCallback = @convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>) -> Void

private final class VoiceRecorderEngine {
    static let shared = VoiceRecorderEngine()

    private let queue = DispatchQueue(label: "com.screenprompter.voicerecorder")
    private let audioEngine = AVAudioEngine()
    private var isRecording = false
    private var outputPath: String = ""
    private var capturedSamples: [Float] = []
    private var targetFormat: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var lastLevelEmit: TimeInterval = 0

    private var onLevel: VoiceLevelCallback?
    private var onStatus: VoiceStatusCallback?

    private let targetSampleRate: Double = 24000.0

    private func emitStatus(_ state: String, _ message: String = "") {
        guard let cb = onStatus else { return }
        state.withCString { sPtr in
            message.withCString { mPtr in
                cb(sPtr, mPtr)
            }
        }
    }

    func start(outputPath: String, onLevel: VoiceLevelCallback?, onStatus: VoiceStatusCallback?) {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.teardown()
            self.outputPath = outputPath
            self.onLevel = onLevel
            self.onStatus = onStatus
            self.capturedSamples = []
            self.isRecording = true

            self.emitStatus("requesting", "正在请求麦克风权限...")

            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                guard let self = self else { return }
                self.queue.async {
                    guard self.isRecording else { return }
                    guard granted else {
                        self.isRecording = false
                        self.emitStatus("error", "未授予麦克风权限，请在「系统设置 → 隐私与安全性 → 麦克风」中允许本应用")
                        return
                    }
                    self.beginCapture()
                }
            }
        }
    }

    private func beginCapture() {
        let inputNode = audioEngine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0 && inputFormat.channelCount > 0 else {
            isRecording = false
            emitStatus("error", "未检测到可用的麦克风输入设备")
            return
        }

        guard let outFmt = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: targetSampleRate,
            channels: 1,
            interleaved: false
        ), let conv = AVAudioConverter(from: inputFormat, to: outFmt) else {
            isRecording = false
            emitStatus("error", "无法初始化音频采样率转换器")
            return
        }

        self.targetFormat = outFmt
        self.converter = conv
        self.capturedSamples.reserveCapacity(Int(targetSampleRate * 20))

        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
            guard let self = self else { return }
            self.processBuffer(buffer, inputFormat: inputFormat)
        }

        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            isRecording = false
            teardown()
            emitStatus("error", "无法启动麦克风录音：\(error.localizedDescription)")
            return
        }

        emitStatus("recording", "正在录制，请自然朗读上方校准文案...")
    }

    private func processBuffer(_ buffer: AVAudioPCMBuffer, inputFormat: AVAudioFormat) {
        queue.async { [weak self] in
            guard let self = self, self.isRecording,
                  let outFmt = self.targetFormat,
                  let conv = self.converter else { return }

            let ratio = outFmt.sampleRate / inputFormat.sampleRate
            let outFrames = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: outFmt, frameCapacity: outFrames) else { return }

            var provided = false
            var convError: NSError?
            conv.convert(to: outBuf, error: &convError) { _, outStatus in
                if provided {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                provided = true
                outStatus.pointee = .haveData
                return buffer
            }

            guard convError == nil, outBuf.frameLength > 0,
                  let channelData = outBuf.floatChannelData?[0] else { return }

            let count = Int(outBuf.frameLength)
            var sumSq: Float = 0
            for i in 0..<count {
                let s = channelData[i]
                self.capturedSamples.append(s)
                sumSq += s * s
            }

            let now = Date().timeIntervalSince1970
            if now - self.lastLevelEmit >= 0.05 {
                self.lastLevelEmit = now
                let rms = sqrt(sumSq / Float(max(count, 1)))
                // Map RMS gently to 0..1 visual meter
                let level = min(1.0, max(0.0, rms * 5.5))
                self.onLevel?(level)
            }

            // Cap maximum single enrollment clip at 25 seconds
            if self.capturedSamples.count >= Int(self.targetSampleRate * 25.0) {
                self.finishAndWrite()
            }
        }
    }

    func stop() {
        queue.async { [weak self] in
            guard let self = self else { return }
            guard self.isRecording else {
                self.emitStatus("stopped", "")
                return
            }
            self.finishAndWrite()
        }
    }

    func cancel() {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.isRecording = false
            self.teardown()
            self.capturedSamples = []
            self.emitStatus("cancelled", "")
        }
    }

    private func finishAndWrite() {
        isRecording = false
        teardown()

        let trimmed = trimSilence(samples: capturedSamples, sampleRate: Int(targetSampleRate))
        capturedSamples = []

        let durationSec = Double(trimmed.count) / targetSampleRate
        guard durationSec >= 1.5 else {
            emitStatus("error", "有效人声时长过短（不足 1.5 秒），请靠近麦克风清晰朗读后重试")
            return
        }

        do {
            try writeWav16BitMono(samples: trimmed, sampleRate: UInt32(targetSampleRate), to: outputPath)
            emitStatus("saved", String(format: "%.2f", durationSec))
        } catch {
            emitStatus("error", "保存录音文件失败：\(error.localizedDescription)")
        }
    }

    private func trimSilence(samples: [Float], sampleRate: Int) -> [Float] {
        guard !samples.isEmpty else { return [] }
        let threshold: Float = 0.012
        let pad = Int(Double(sampleRate) * 0.14)

        var firstIdx = 0
        while firstIdx < samples.count && abs(samples[firstIdx]) < threshold {
            firstIdx += 1
        }
        var lastIdx = samples.count - 1
        while lastIdx > firstIdx && abs(samples[lastIdx]) < threshold {
            lastIdx -= 1
        }
        if firstIdx >= lastIdx {
            return samples
        }
        let start = max(0, firstIdx - pad)
        let end = min(samples.count - 1, lastIdx + pad)
        return Array(samples[start...end])
    }

    private func writeWav16BitMono(samples: [Float], sampleRate: UInt32, to path: String) throws {
        let url = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )

        // Gentle peak normalization if needed
        var peak: Float = 0
        for s in samples {
            let a = abs(s)
            if a > peak { peak = a }
        }
        let gain: Float = peak > 0.95 ? (0.92 / peak) : 1.0

        let numChannels: UInt16 = 1
        let bitsPerSample: UInt16 = 16
        let byteRate: UInt32 = sampleRate * UInt32(numChannels) * UInt32(bitsPerSample / 8)
        let blockAlign: UInt16 = numChannels * (bitsPerSample / 8)
        let dataSize: UInt32 = UInt32(samples.count * 2)
        let riffSize: UInt32 = 36 + dataSize

        var data = Data(capacity: Int(44 + dataSize))
        func appendLE<T: FixedWidthInteger>(_ v: T) {
            var le = v.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }

        data.append(contentsOf: "RIFF".utf8)
        appendLE(riffSize)
        data.append(contentsOf: "WAVE".utf8)
        data.append(contentsOf: "fmt ".utf8)
        appendLE(UInt32(16))
        appendLE(UInt16(1)) // PCM
        appendLE(numChannels)
        appendLE(sampleRate)
        appendLE(byteRate)
        appendLE(blockAlign)
        appendLE(bitsPerSample)
        data.append(contentsOf: "data".utf8)
        appendLE(dataSize)

        for s in samples {
            let clamped = max(-1.0, min(1.0, s * gain))
            let intVal = Int16(clamped * 32767.0)
            appendLE(intVal)
        }

        try data.write(to: url, options: .atomic)
    }

    private func teardown() {
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        audioEngine.inputNode.removeTap(onBus: 0)
        converter = nil
        targetFormat = nil
    }
}

@_cdecl("voice_record_start")
public func voice_record_start(
    outputPathPtr: UnsafePointer<CChar>?,
    onLevel: VoiceLevelCallback?,
    onStatus: VoiceStatusCallback?
) {
    let path = outputPathPtr.map { String(cString: $0) } ?? ""
    VoiceRecorderEngine.shared.start(outputPath: path, onLevel: onLevel, onStatus: onStatus)
}

@_cdecl("voice_record_stop")
public func voice_record_stop() {
    VoiceRecorderEngine.shared.stop()
}

@_cdecl("voice_record_cancel")
public func voice_record_cancel() {
    VoiceRecorderEngine.shared.cancel()
}
