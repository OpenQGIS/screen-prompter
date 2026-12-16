#!/usr/bin/env python3
"""
Screen Prompter Local Voice Cloning TTS Server.

Runs inside an isolated uv-managed Python environment under the app data
directory so end users never need to install Python manually.
- Apple Silicon macOS: uses mlx-audio (Qwen3-TTS Base zero-shot voice cloning).
- Other platforms (Windows / Intel macOS / Linux): uses f5-tts as fallback.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import platform
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

IS_APPLE_SILICON = (
    sys.platform == "darwin" and platform.machine().lower() in ("arm64", "aarch64")
)

DEFAULT_MLX_MODEL = os.environ.get(
    "PROMPTER_TTS_MODEL",
    "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16",
)


def split_text_chunks(text: str, max_chars: int = 120) -> list[str]:
    """Split long prompter scripts into natural sentence chunks for stable synthesis."""
    cleaned = re.sub(r"\s+", " ", text.strip())
    if not cleaned:
        return []
    if len(cleaned) <= max_chars:
        return [cleaned]

    # Split on Chinese / English sentence terminators while keeping punctuation
    parts = re.split(r"(?<=[。！？!?；;\n])", cleaned)
    chunks: list[str] = []
    buf = ""
    for part in parts:
        part = part.strip()
        if not part:
            continue
        if len(buf) + len(part) <= max_chars:
            buf += part
        else:
            if buf:
                chunks.append(buf)
            if len(part) <= max_chars:
                buf = part
            else:
                # Hard-split overly long clauses by comma or length
                subparts = re.split(r"(?<=[，,、：:])", part)
                sub_buf = ""
                for sp in subparts:
                    if len(sub_buf) + len(sp) <= max_chars:
                        sub_buf += sp
                    else:
                        if sub_buf:
                            chunks.append(sub_buf)
                        while len(sp) > max_chars:
                            chunks.append(sp[:max_chars])
                            sp = sp[max_chars:]
                        sub_buf = sp
                buf = sub_buf
    if buf:
        chunks.append(buf)
    return chunks


class VoiceCloneEngine:
    def __init__(self, model_id: str) -> None:
        self.model_id = model_id
        self.backend = "mlx-audio" if IS_APPLE_SILICON else "f5-tts"
        self._model: Any = None
        self._lock = threading.Lock()
        self._infer_lock = threading.Lock()
        self.loading = False
        self.ready = False
        self.last_error: str | None = None

    def ensure_loaded(self) -> None:
        if self.ready and self._model is not None:
            return
        with self._lock:
            if self.ready and self._model is not None:
                return
            self.loading = True
            self.last_error = None
            try:
                t0 = time.time()
                print(
                    f"[tts-server] Loading backend={self.backend} model={self.model_id}...",
                    flush=True,
                )
                if self.backend == "mlx-audio":
                    from mlx_audio.tts.utils import load_model

                    self._model = load_model(self.model_id)
                else:
                    from f5_tts.api import F5TTS

                    self._model = F5TTS()
                self.ready = True
                print(
                    f"[tts-server] Model ready in {time.time() - t0:.2f}s",
                    flush=True,
                )
            except Exception as exc:
                self.last_error = f"{type(exc).__name__}: {exc}"
                traceback.print_exc()
                raise
            finally:
                self.loading = False

    def synthesize_wav_bytes(
        self,
        text: str,
        ref_audio: str,
        ref_text: str,
        speed: float = 1.0,
    ) -> bytes:
        ref_path = Path(ref_audio)
        if not ref_path.is_file():
            raise FileNotFoundError(f"Reference audio not found: {ref_audio}")

        chunks = split_text_chunks(text)
        if not chunks:
            raise ValueError("Synthesis text is empty")

        self.ensure_loaded()

        with self._infer_lock:
            audio_segments: list[np.ndarray] = []
            sample_rate = 24000

            for idx, chunk in enumerate(chunks):
                if self.backend == "mlx-audio":
                    kwargs: dict[str, Any] = {
                        "text": chunk,
                        "ref_audio": str(ref_path),
                        "ref_text": ref_text,
                    }
                    if abs(speed - 1.0) > 0.01:
                        kwargs["speed"] = float(speed)
                    try:
                        results = list(self._model.generate(**kwargs))
                    except TypeError:
                        # Fallback if a specific model does not accept speed kwarg
                        kwargs.pop("speed", None)
                        results = list(self._model.generate(**kwargs))

                    if not results:
                        continue
                    sample_rate = int(getattr(results[0], "sample_rate", 24000))
                    seg = np.concatenate(
                        [np.asarray(r.audio, dtype=np.float32).reshape(-1) for r in results]
                    )
                else:
                    wav, sr, _ = self._model.infer(
                        ref_file=str(ref_path),
                        ref_text=ref_text,
                        gen_text=chunk,
                        speed=float(speed),
                    )
                    sample_rate = int(sr)
                    seg = np.asarray(wav, dtype=np.float32).reshape(-1)

                if seg.size > 0:
                    audio_segments.append(seg)
                    if idx < len(chunks) - 1:
                        # 180ms natural pause between sentences
                        pause = np.zeros(int(sample_rate * 0.18), dtype=np.float32)
                        audio_segments.append(pause)

            if not audio_segments:
                raise RuntimeError("Model produced empty audio output")

            full_audio = np.concatenate(audio_segments)
            # Peak normalize safely to avoid clipping
            peak = float(np.max(np.abs(full_audio)))
            if peak > 0.98:
                full_audio = full_audio * (0.95 / peak)

            buf = io.BytesIO()
            sf.write(buf, full_audio, sample_rate, format="WAV", subtype="PCM_16")
            return buf.getvalue()


def make_handler(engine: VoiceCloneEngine, server_ref: list[ThreadingHTTPServer]):
    class TTSHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            print(f"[tts-server] {self.address_string()} - {format % args}", flush=True)

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            if self.path == "/health":
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "backend": engine.backend,
                        "model": engine.model_id,
                        "ready": engine.ready,
                        "loading": engine.loading,
                        "error": engine.last_error,
                    },
                )
                return
            self._send_json(404, {"error": "Not found"})

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                self._send_json(400, {"error": "Invalid JSON body"})
                return

            if self.path == "/preload":
                try:
                    engine.ensure_loaded()
                    self._send_json(
                        200,
                        {"status": "ready", "model": engine.model_id, "backend": engine.backend},
                    )
                except Exception as exc:
                    self._send_json(500, {"error": str(exc)})
                return

            if self.path == "/shutdown":
                self._send_json(200, {"status": "shutting_down"})
                if server_ref:
                    threading.Thread(target=server_ref[0].shutdown, daemon=True).start()
                return

            if self.path == "/synthesize":
                text = str(body.get("text", "")).strip()
                ref_audio = str(body.get("ref_audio", "")).strip()
                ref_text = str(body.get("ref_text", "")).strip()
                speed = float(body.get("speed", 1.0))

                if not text:
                    self._send_json(400, {"error": "Missing text"})
                    return
                if not ref_audio:
                    self._send_json(400, {"error": "Missing ref_audio"})
                    return

                try:
                    t0 = time.time()
                    wav_bytes = engine.synthesize_wav_bytes(
                        text=text,
                        ref_audio=ref_audio,
                        ref_text=ref_text,
                        speed=speed,
                    )
                    elapsed = time.time() - t0
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(len(wav_bytes)))
                    self.send_header("X-Inference-Seconds", f"{elapsed:.2f}")
                    self.end_headers()
                    self.wfile.write(wav_bytes)
                except Exception as exc:
                    traceback.print_exc()
                    self._send_json(500, {"error": str(exc)})
                return

            self._send_json(404, {"error": "Not found"})

    return TTSHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="Screen Prompter Local Voice Clone TTS Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--model", default=DEFAULT_MLX_MODEL)
    parser.add_argument("--preload", action="store_true")
    args = parser.parse_args()

    engine = VoiceCloneEngine(model_id=args.model)
    server_ref: list[ThreadingHTTPServer] = []
    server = ThreadingHTTPServer((args.host, args.port), make_handler(engine, server_ref))
    server_ref.append(server)

    print(
        f"[tts-server] Listening on http://{args.host}:{args.port} "
        f"(backend={engine.backend}, model={engine.model_id})",
        flush=True,
    )

    if args.preload:
        threading.Thread(target=engine.ensure_loaded, daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
