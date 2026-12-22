"""Derecho Kokoro speech service: a tiny local HTTP wrapper around Kokoro-82M.

Runs on CPU with kokoro-onnx (MIT) and the Kokoro-82M v1.0 ONNX weights
(Apache-2.0, https://huggingface.co/hexgrad/Kokoro-82M). No GPU, no API key.

  GET  /health      -> {"ok": true, "model": ..., "voices": n}
  POST /synthesize  {"text", "voice", "speed", "lang"} -> audio/wav
                    (16-bit PCM mono, 24 kHz), headers X-Audio-Seconds and
                    X-Synth-Seconds.

One synthesis at a time (a lock): the hub speaks one sentence at a time anyway,
and two at once would only slow both down on a small CPU.

Env: KOKORO_MODEL, KOKORO_VOICES (file paths), KOKORO_HOST (default 127.0.0.1;
the Docker image sets 0.0.0.0 and compose publishes it on 127.0.0.1 only),
KOKORO_PORT (default 8880).
"""

import io
import json
import os
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from kokoro_onnx import Kokoro

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.environ.get("KOKORO_MODEL") or os.path.join(HERE, "models", "kokoro-v1.0.onnx")
VOICES = os.environ.get("KOKORO_VOICES") or os.path.join(HERE, "models", "voices-v1.0.bin")
HOST = os.environ.get("KOKORO_HOST") or "127.0.0.1"
PORT = int(os.environ.get("KOKORO_PORT") or 8880)
MAX_TEXT = 2000
LANGS = {"en-us", "en-gb"}


def log(msg):
    print(f"[kokoro] {msg}", flush=True)


for p in (MODEL, VOICES):
    if not os.path.exists(p):
        log(f"missing {p} (see docs/LIVE-TEST.md, 'Kokoro')")
        sys.exit(2)

t0 = time.time()
kokoro = Kokoro(MODEL, VOICES)
VOICE_NAMES = set(kokoro.get_voices())
kokoro.create("Warm up.", voice="am_michael", speed=1.0, lang="en-us")
log(f"loaded {os.path.basename(MODEL)} with {len(VOICE_NAMES)} voices in {time.time() - t0:.1f}s")
lock = threading.Lock()


def to_wav(samples, rate):
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    server_version = "derecho-kokoro/1"

    def log_message(self, fmt, *args):  # quiet access log
        pass

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] in ("/health", "/"):
            return self._json(200, {"ok": True, "model": os.path.basename(MODEL), "voices": len(VOICE_NAMES)})
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        if self.path.split("?")[0] != "/synthesize":
            return self._json(404, {"ok": False, "error": "not found"})
        try:
            n = int(self.headers.get("content-length") or 0)
            req = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self._json(400, {"ok": False, "error": "body must be JSON"})
        text = str(req.get("text") or "").strip()
        voice = str(req.get("voice") or "")
        lang = str(req.get("lang") or "en-us")
        try:
            speed = float(req.get("speed") or 1.0)
        except (TypeError, ValueError):
            speed = -1
        if not text or len(text) > MAX_TEXT:
            return self._json(400, {"ok": False, "error": f"text must be 1-{MAX_TEXT} characters"})
        if voice not in VOICE_NAMES:
            return self._json(400, {"ok": False, "error": f"unknown voice {voice}"})
        if lang not in LANGS:
            return self._json(400, {"ok": False, "error": f"lang must be one of {sorted(LANGS)}"})
        if not 0.5 <= speed <= 2.0:
            return self._json(400, {"ok": False, "error": "speed must be 0.5-2.0"})
        try:
            with lock:
                t = time.time()
                samples, rate = kokoro.create(text, voice=voice, speed=speed, lang=lang)
                took = time.time() - t
        except Exception as e:  # never kill the server on one bad line
            log(f"error: {e}")
            return self._json(500, {"ok": False, "error": str(e)})
        audio_s = len(samples) / rate
        body = to_wav(samples, rate)
        log(f"{voice} x{speed} {len(text)} chars -> {audio_s:.2f}s audio in {took:.2f}s (RTF {took / max(audio_s, 0.01):.2f})")
        self.send_response(200)
        self.send_header("content-type", "audio/wav")
        self.send_header("content-length", str(len(body)))
        self.send_header("x-audio-seconds", f"{audio_s:.3f}")
        self.send_header("x-synth-seconds", f"{took:.3f}")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    log(f"listening on http://{HOST}:{PORT}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
