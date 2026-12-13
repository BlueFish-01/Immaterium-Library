# -*- coding: utf-8 -*-
"""假 TTS：给前端验证朗读链路用。

时长按字数估算（约 3.6 字/秒），内容为静音，返回合法 wav。
POST /tts {"text": "..."} -> audio/wav
"""
import io
import json
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RATE = 24000
PORT = 9890


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else b"{}"
        try:
            req = json.loads(body or b"{}")
        except Exception:
            req = {}
        text = req.get("text") or ""
        dur = max(0.6, len(text) * 0.28)
        frames = int(RATE * dur)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(b"\x00\x00" * frames)
        data = buf.getvalue()
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    print("mock tts on http://127.0.0.1:%d" % PORT, flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
