/**
 * Cross-platform Web Audio API recorder fallback (used on Windows / non-macOS).
 * Captures microphone audio, downsamples to 24kHz mono, trims leading/trailing
 * silence, and encodes a standard 16-bit PCM WAV as base64.
 */

const TARGET_SAMPLE_RATE = 24000;

export interface WebRecordResult {
  wavBase64: string;
  durationSec: number;
}

export class WebWavRecorder {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private inputSampleRate = 48000;

  async start(onLevel?: (level: number) => void): Promise<void> {
    this.cleanup();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前环境不支持麦克风录音 API");
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const processor = audioCtx.createScriptProcessor(2048, 1, 1);

    this.stream = stream;
    this.audioCtx = audioCtx;
    this.source = source;
    this.processor = processor;
    this.inputSampleRate = audioCtx.sampleRate;
    this.chunks = [];

    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.chunks.push(copy);

      if (onLevel) {
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) {
          sumSq += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSq / Math.max(input.length, 1));
        onLevel(Math.min(1, Math.max(0, rms * 5.5)));
      }
    };

    source.connect(processor);
    processor.connect(audioCtx.destination);
  }

  stop(): WebRecordResult {
    const sampleRate = this.inputSampleRate;
    const totalLen = this.chunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    this.cleanup();

    const resampled = resampleLinear(merged, sampleRate, TARGET_SAMPLE_RATE);
    const trimmed = trimSilence(resampled, TARGET_SAMPLE_RATE);
    const durationSec = trimmed.length / TARGET_SAMPLE_RATE;

    if (durationSec < 1.5) {
      throw new Error("有效人声时长过短（不足 1.5 秒），请靠近麦克风清晰朗读后重试");
    }

    const wavBytes = encodeWav16Mono(trimmed, TARGET_SAMPLE_RATE);
    return {
      wavBase64: bytesToBase64(wavBytes),
      durationSec: Math.round(durationSec * 100) / 100,
    };
  }

  cancel(): void {
    this.cleanup();
  }

  private cleanup(): void {
    try {
      this.processor?.disconnect();
      this.source?.disconnect();
      this.stream?.getTracks().forEach((t) => t.stop());
      if (this.audioCtx && this.audioCtx.state !== "closed") {
        void this.audioCtx.close();
      }
    } catch {
      // ignore cleanup error
    }
    this.processor = null;
    this.source = null;
    this.stream = null;
    this.audioCtx = null;
    this.chunks = [];
  }
}

function resampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const frac = srcIdx - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

function trimSilence(samples: Float32Array, sampleRate: number): Float32Array {
  if (samples.length === 0) return samples;
  const threshold = 0.012;
  const pad = Math.floor(sampleRate * 0.14);
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < threshold) {
    first++;
  }
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < threshold) {
    last--;
  }
  if (first >= last) return samples;
  const start = Math.max(0, first - pad);
  const end = Math.min(samples.length, last + pad + 1);
  return samples.subarray(start, end);
}

function encodeWav16Mono(samples: Float32Array, sampleRate: number): Uint8Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const gain = peak > 0.95 ? 0.92 / peak : 1.0;

  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] * gain));
    view.setInt16(offset, Math.round(clamped * 32767), true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBlobUrl(base64: string, mime = "audio/wav"): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime });
  return URL.createObjectURL(blob);
}
