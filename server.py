# -*- coding: utf-8 -*-
"""亚空间Library 电脑端服务：书库、下发成品、批注/进度同步。

零第三方依赖：http.server + sqlite3 + zipfile。
"""

from __future__ import annotations

import glob
import json
import hashlib
import mimetypes
import os
import re
import socket
import sys
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from lib import db, epub  # noqa: E402

WEB = os.path.join(ROOT, "web")
DATA = os.path.join(ROOT, "data")
BOOKS_DIR = os.path.join(DATA, "books")
IMAGES_DIR = os.path.join(DATA, "images")
DB_PATH = os.path.join(DATA, "library.db")
PORT = int(os.environ.get("WARP_PORT", "8899"))


def ensure_dirs():
    for d in (DATA, BOOKS_DIR, IMAGES_DIR):
        os.makedirs(d, exist_ok=True)


def lan_ip():
    """取本机在局域网里的 IPv4（不依赖外部网络真的通）。"""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
        finally:
            s.close()
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"


class Handler(BaseHTTPRequestHandler):
    server_version = "ImmateriumLibrary/0.4"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if os.environ.get("WL_VERBOSE"):
            sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    # ------------------------------------------------ 基础响应
    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj, ensure_ascii=False))

    def _err(self, msg, code=400):
        self._json({"error": msg}, code)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    # ------------------------------------------------ CORS 预检
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ------------------------------------------------ GET
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        p = u.path
        q = urllib.parse.parse_qs(u.query)
        try:
            if p == "/api/status":
                ip = lan_ip()
                return self._json({
                    "ok": True,
                    "books": len(db.list_books(DB_PATH)),
                    "lanIp": ip,
                    "port": PORT,
                    "phoneUrl": "http://%s:%d" % (ip, PORT),
                    "time": time.time(),
                })
            if p == "/api/sync":
                since = float((q.get("since") or ["0"])[0])
                return self._json(self._sync_payload(since))
            if p == "/api/books":
                return self._json({"books": db.list_books(DB_PATH)})
            if p == "/api/shelves":
                return self._json({"shelves": db.list_shelves(DB_PATH)})
            m = re.match(r"^/api/books/(\d+)$", p)
            if m:
                b = db.get_book(DB_PATH, int(m.group(1)))
                return self._json(b) if b else self._err("not found", 404)
            m = re.match(r"^/api/books/(\d+)/package$", p)
            if m:
                pkg = db.get_package(DB_PATH, int(m.group(1)))
                return self._json(pkg) if pkg else self._err("not found", 404)
            m = re.match(r"^/api/books/(\d+)/cover$", p)
            if m:
                return self._cover(int(m.group(1)))
            m = re.match(r"^/api/books/(\d+)/annotations$", p)
            if m:
                ch = q.get("chapter")
                rows = db.list_annotations(
                    DB_PATH, int(m.group(1)), int(ch[0]) if ch else None)
                rows = [r for r in rows if not r.get("deleted")]
                return self._json({"annotations": rows})
            m = re.match(r"^/api/books/(\d+)/progress$", p)
            if m:
                return self._json(db.get_progress(DB_PATH, int(m.group(1))) or {})
            m = re.match(r"^/api/books/(\d+)/notes$", p)
            if m:
                ch = q.get("chapter")
                rows = db.list_notes(
                    DB_PATH, int(m.group(1)), int(ch[0]) if ch else None)
                return self._json({"notes": rows})
            m = re.match(r"^/api/books/(\d+)/bookmarks$", p)
            if m:
                return self._json(
                    {"bookmarks": db.list_bookmarks(DB_PATH, int(m.group(1)))})
            if p == "/apk":
                return self._apk()
            return self._static(p)
        except Exception as e:  # noqa: BLE001
            try:
                return self._err("server error: %s" % e, 500)
            except Exception:
                return

    # ------------------------------------------------ POST
    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        p = u.path
        try:
            if p == "/api/import":
                return self._import(u)
            if p == "/api/sync":
                body = json.loads(self._body() or b"{}")
                return self._json(self._do_sync(body))
            m = re.match(r"^/api/books/(\d+)/annotations$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                body["book_id"] = int(m.group(1))
                return self._json({"id": db.add_annotation(DB_PATH, body)})
            m = re.match(r"^/api/books/(\d+)/annotations/clear$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                ids = db.delete_annotations_in_range(
                    DB_PATH, int(m.group(1)), body.get("chapter", 0),
                    body.get("para", 0), body.get("start", 0), body.get("end", 0))
                return self._json({"removed": ids})
            m = re.match(r"^/api/books/(\d+)/annotations/clear-chapter$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                n = db.delete_chapter_annotations(
                    DB_PATH, int(m.group(1)), body.get("chapter", 0))
                return self._json({"removed": n})
            m = re.match(r"^/api/books/(\d+)/annotations/(\d+)$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                db.update_annotation_note(
                    DB_PATH, int(m.group(2)), body.get("note", ""))
                return self._json({"ok": True})
            m = re.match(r"^/api/books/(\d+)/progress$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                bid = int(m.group(1))
                db.set_progress(DB_PATH, bid, body.get("chapter", 0),
                                body.get("para", 0), body.get("sentence", 0))
                return self._json({"ok": True})
            m = re.match(r"^/api/books/(\d+)/notes$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                body["book_id"] = int(m.group(1))
                body.setdefault("uuid", uuid.uuid4().hex)
                body.setdefault("updated_at", time.time())
                return self._json({"id": db.upsert_note(DB_PATH, body),
                                   "uuid": body["uuid"]})
            m = re.match(r"^/api/books/(\d+)/notes/(\d+)$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                db.update_note(DB_PATH, int(m.group(2)), body.get("content", ""))
                return self._json({"ok": True})
            m = re.match(r"^/api/books/(\d+)/bookmarks$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                body["book_id"] = int(m.group(1))
                return self._json({"id": db.add_bookmark(DB_PATH, body)})
            if p == "/api/delete":
                body = json.loads(self._body() or b"{}")
                db.delete_book(DB_PATH, int(body.get("id", 0)))
                return self._json({"ok": True})
            if p == "/api/shelves":
                body = json.loads(self._body() or b"{}")
                return self._json({"id": db.add_shelf(DB_PATH, body.get("name", "新书库"))})
            m = re.match(r"^/api/shelves/(\d+)$", p)
            if m:
                body = json.loads(self._body() or b"{}")
                db.rename_shelf(DB_PATH, int(m.group(1)), body.get("name", ""))
                return self._json({"ok": True})
            if p == "/api/book/shelf":
                body = json.loads(self._body() or b"{}")
                db.set_book_shelf(DB_PATH, int(body.get("id", 0)),
                                  int(body.get("shelf_id", 0)))
                return self._json({"ok": True})
            return self._err("not found", 404)
        except Exception as e:  # noqa: BLE001
            try:
                return self._err("server error: %s" % e, 500)
            except Exception:
                return

    # ------------------------------------------------ DELETE
    def do_DELETE(self):
        u = urllib.parse.urlparse(self.path)
        ma = re.match(r"^/api/annotations/(\d+)$", u.path)
        mn = re.match(r"^/api/notes/(\d+)$", u.path)
        ms = re.match(r"^/api/shelves/(\d+)$", u.path)
        mb = re.match(r"^/api/bookmarks/(\d+)$", u.path)
        try:
            if ma:
                db.delete_annotation(DB_PATH, int(ma.group(1)))
                return self._json({"ok": True})
            if mn:
                db.delete_note(DB_PATH, int(mn.group(1)))
                return self._json({"ok": True})
            if mb:
                db.delete_bookmark(DB_PATH, int(mb.group(1)))
                return self._json({"ok": True})
            if ms:
                db.delete_shelf(DB_PATH, int(ms.group(1)))
                return self._json({"ok": True})
            return self._err("not found", 404)
        except Exception as e:  # noqa: BLE001
            try:
                return self._err("server error: %s" % e, 500)
            except Exception:
                return

    # ------------------------------------------------ 同步
    def _sync_payload(self, since):
        return {
            "annotations": db.changes_since(DB_PATH, since),
            "progress": db.progress_since(DB_PATH, since),
            "notes": db.notes_since(DB_PATH, since),
            "bookmarks": db.bookmarks_since(DB_PATH, since),
            "serverTime": time.time(),
        }

    def _do_sync(self, body):
        since = float(body.get("since") or 0)
        for a in body.get("annotations") or []:
            try:
                db.upsert_annotation(DB_PATH, a)
            except Exception:  # noqa: BLE001
                pass
        for pr in body.get("progress") or []:
            try:
                db.upsert_progress(DB_PATH, pr)
            except Exception:  # noqa: BLE001
                pass
        for n in body.get("notes") or []:
            try:
                db.upsert_note(DB_PATH, n)
            except Exception:  # noqa: BLE001
                pass
        for bm in body.get("bookmarks") or []:
            try:
                db.upsert_bookmark(DB_PATH, bm)
            except Exception:  # noqa: BLE001
                pass
        return self._sync_payload(since)

    # ------------------------------------------------ 具体处理
    def _cover(self, book_id):
        b = db.get_book(DB_PATH, book_id)
        if not b or not b.get("cover"):
            return self._err("no cover", 404)
        path = os.path.join(IMAGES_DIR, str(book_id), b["cover"])
        if not os.path.isfile(path):
            return self._err("no cover file", 404)
        with open(path, "rb") as f:
            data = f.read()
        ctype = mimetypes.guess_type(path)[0] or "image/jpeg"
        return self._send(200, data, ctype)

    def _apk(self):
        # 开发版在构建目录里；分享包把 apk 放在项目根，两种都要认
        candidates = [
            os.path.join(ROOT, "android", "app", "build", "outputs",
                         "apk", "debug", "app-debug.apk"),
            os.path.join(ROOT, "Immaterium-Library.apk"),
            os.path.join(ROOT, "warp-library.apk"),  # 兼容旧分享包
        ]
        candidates.extend(sorted(glob.glob(os.path.join(ROOT, "*.apk"))))
        apk = next((p for p in candidates if os.path.isfile(p)), None)
        if not apk:
            return self._err("APK 还没构建", 404)
        with open(apk, "rb") as f:
            data = f.read()
        return self._send(200, data, "application/vnd.android.package-archive",
                          {"Content-Disposition": 'attachment; filename="Immaterium-Library.apk"'})

    def _static(self, p):
        if p in ("", "/"):
            p = "/index.html"
        rel = urllib.parse.unquote(p.lstrip("/"))
        full = os.path.normpath(os.path.join(WEB, rel))
        root = os.path.normpath(WEB)
        if not (full == root or full.startswith(root + os.sep)):
            return self._err("forbidden", 403)
        if not os.path.isfile(full):
            return self._err("not found: %s" % rel, 404)
        with open(full, "rb") as f:
            data = f.read()
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",
                                                  "application/json"):
            ctype += "; charset=utf-8"
        return self._send(200, data, ctype)

    def _import(self, u):
        q = urllib.parse.parse_qs(u.query)
        fname = (q.get("filename") or ["book.epub"])[0]
        data = self._body()
        if not data:
            return self._err("empty upload")
        tmp = os.path.join(BOOKS_DIR, uuid.uuid4().hex + ".epub")
        with open(tmp, "wb") as f:
            f.write(data)
        try:
            info = epub.parse_epub(tmp)
        except Exception as e:  # noqa: BLE001
            os.remove(tmp)
            return self._err("解析失败: %s" % e)
        if not info["chapters"]:
            os.remove(tmp)
            return self._err("解析失败：这本书里没有可读的正文")

        # 稳定指纹：优先 EPUB 自带的 identifier，没有就用文件哈希
        uid = (info.get("identifier") or "").strip()
        if not uid:
            uid = hashlib.sha256(data).hexdigest()

        meta = {
            "title": info["title"],
            "creator": info["creator"],
            "cover": "",
            "path": os.path.basename(tmp),
            "book_uid": uid,
        }

        existing = db.get_book_by_uid(DB_PATH, uid)
        replaced = False
        if existing:
            db.replace_book(DB_PATH, existing["id"], meta, info["chapters"])
            book_id = existing["id"]
            replaced = True
        else:
            book_id = db.add_book(DB_PATH, meta, info["chapters"])

        cov = info.get("cover")
        if cov and cov in info.get("images", {}):
            d = os.path.join(IMAGES_DIR, str(book_id))
            os.makedirs(d, exist_ok=True)
            name = os.path.basename(cov)
            with open(os.path.join(d, name), "wb") as f:
                f.write(info["images"][cov])
            db.set_cover(DB_PATH, book_id, name)

        return self._json({
            "id": book_id,
            "title": info["title"],
            "chapters": len(info["chapters"]),
            "filename": fname,
            "replaced": replaced,
        })


def main():
    ensure_dirs()
    db.init(DB_PATH)
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print("亚空间Library 已启动")
    print("  本机: http://127.0.0.1:%d" % PORT)
    print("  手机: http://<本机局域网IP>:%d" % PORT)
    print("  Ctrl+C 退出")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已退出")


if __name__ == "__main__":
    main()
