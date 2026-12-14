# -*- coding: utf-8 -*-
"""SQLite 书库：书籍、章节、标注、进度、音频索引。

零第三方依赖。每个函数自己开关连接，避免多线程共享连接的问题。
"""

from __future__ import annotations

import json
import sqlite3
import time
import uuid

SCHEMA = """
CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    creator TEXT,
    cover TEXT,
    path TEXT,
    imported_at REAL,
    chapters INTEGER,
    shelf_id INTEGER DEFAULT 0,
    book_uid TEXT
);
CREATE TABLE IF NOT EXISTS shelves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    created_at REAL
);
CREATE TABLE IF NOT EXISTS chapters (
    book_id INTEGER,
    idx INTEGER,
    title TEXT,
    paragraphs TEXT,
    PRIMARY KEY (book_id, idx)
);
CREATE TABLE IF NOT EXISTS annotations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    book_id INTEGER,
    chapter INTEGER,
    para INTEGER,
    start INTEGER,
    end INTEGER,
    style TEXT,
    note TEXT,
    quote TEXT,
    created_at REAL,
    updated_at REAL,
    deleted INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS progress (
    book_id INTEGER PRIMARY KEY,
    chapter INTEGER,
    para INTEGER,
    sentence INTEGER,
    updated_at REAL
);
CREATE TABLE IF NOT EXISTS book_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    book_id INTEGER,
    chapter INTEGER,
    content TEXT,
    created_at REAL,
    updated_at REAL,
    deleted INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS audio (
    book_id INTEGER,
    chapter INTEGER,
    sent INTEGER,
    path TEXT,
    duration REAL,
    PRIMARY KEY (book_id, chapter, sent)
);
CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    book_id INTEGER,
    chapter INTEGER,
    para INTEGER,
    excerpt TEXT,
    created_at REAL,
    updated_at REAL,
    deleted INTEGER DEFAULT 0
);
"""


def _con(db_path):
    con = sqlite3.connect(db_path, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    return con


def _columns(con, table):
    return {r[1] for r in con.execute("PRAGMA table_info(%s)" % table)}


def _migrate(con):
    cols = _columns(con, "annotations")
    if "uuid" not in cols:
        con.execute("ALTER TABLE annotations ADD COLUMN uuid TEXT")
    if "updated_at" not in cols:
        con.execute("ALTER TABLE annotations ADD COLUMN updated_at REAL")
    if "deleted" not in cols:
        con.execute("ALTER TABLE annotations ADD COLUMN deleted INTEGER DEFAULT 0")
    # 给存量数据补 uuid / updated_at
    rows = con.execute(
        "SELECT id, created_at FROM annotations"
        " WHERE uuid IS NULL OR uuid=''").fetchall()
    for r in rows:
        con.execute(
            "UPDATE annotations SET uuid=?, updated_at=? WHERE id=?",
            (uuid.uuid4().hex, r[1] or 0.0, r[0]))

    bcols = _columns(con, "books")
    if "shelf_id" not in bcols:
        con.execute("ALTER TABLE books ADD COLUMN shelf_id INTEGER DEFAULT 0")
    if "book_uid" not in bcols:
        con.execute("ALTER TABLE books ADD COLUMN book_uid TEXT")


def init(db_path):
    con = _con(db_path)
    con.executescript(SCHEMA)
    _migrate(con)
    con.commit()
    con.close()


def add_book(db_path, meta, chapters):
    """meta: {title, creator, cover, path, book_uid}; chapters: [{title, paragraphs}]"""
    con = _con(db_path)
    try:
        cur = con.execute(
            "INSERT INTO books(title, creator, cover, path, imported_at, chapters, book_uid)"
            " VALUES(?,?,?,?,?,?,?)",
            (meta.get("title", ""), meta.get("creator", ""),
             meta.get("cover", ""), meta.get("path", ""), time.time(),
             len(chapters), meta.get("book_uid")),
        )
        book_id = cur.lastrowid
        rows = [
            (book_id, i, ch.get("title", ""),
             json.dumps(ch.get("paragraphs", []), ensure_ascii=False))
            for i, ch in enumerate(chapters)
        ]
        con.executemany(
            "INSERT INTO chapters(book_id, idx, title, paragraphs) VALUES(?,?,?,?)", rows)
        con.commit()
        return book_id
    finally:
        con.close()


def set_cover(db_path, book_id, name):
    con = _con(db_path)
    try:
        con.execute("UPDATE books SET cover=? WHERE id=?", (name, book_id))
        con.commit()
    finally:
        con.close()


# ---------------------------------------------------------------- 书库（分组）
def list_shelves(db_path):
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT s.*, (SELECT COUNT(*) FROM books b WHERE b.shelf_id=s.id) AS count"
            " FROM shelves s ORDER BY s.id").fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def add_shelf(db_path, name):
    con = _con(db_path)
    try:
        cur = con.execute(
            "INSERT INTO shelves(name, created_at) VALUES(?,?)",
            (name, time.time()))
        con.commit()
        return cur.lastrowid
    finally:
        con.close()


def rename_shelf(db_path, shelf_id, name):
    con = _con(db_path)
    try:
        con.execute("UPDATE shelves SET name=? WHERE id=?", (name, shelf_id))
        con.commit()
    finally:
        con.close()


def delete_shelf(db_path, shelf_id):
    """删书库，里面的书退回未分类。"""
    con = _con(db_path)
    try:
        con.execute("UPDATE books SET shelf_id=0 WHERE shelf_id=?", (shelf_id,))
        con.execute("DELETE FROM shelves WHERE id=?", (shelf_id,))
        con.commit()
    finally:
        con.close()


def set_book_shelf(db_path, book_id, shelf_id):
    con = _con(db_path)
    try:
        con.execute("UPDATE books SET shelf_id=? WHERE id=?", (shelf_id, book_id))
        con.commit()
    finally:
        con.close()


def list_books(db_path):
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT b.*, p.chapter, p.para, p.sentence,"
            " p.updated_at AS last_read FROM books b"
            " LEFT JOIN progress p ON p.book_id=b.id ORDER BY b.id DESC").fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def get_book(db_path, book_id):
    con = _con(db_path)
    try:
        row = con.execute("SELECT * FROM books WHERE id=?", (book_id,)).fetchone()
        return dict(row) if row else None
    finally:
        con.close()


def get_book_by_uid(db_path, uid):
    if not uid:
        return None
    con = _con(db_path)
    try:
        row = con.execute("SELECT * FROM books WHERE book_uid=?", (uid,)).fetchone()
        return dict(row) if row else None
    finally:
        con.close()


def replace_book(db_path, book_id, meta, chapters):
    """同一本书重导：换章节和元数据，保留 id（批注/进度跟着 id）。"""
    con = _con(db_path)
    try:
        con.execute("DELETE FROM chapters WHERE book_id=?", (book_id,))
        rows = [
            (book_id, i, ch.get("title", ""),
             json.dumps(ch.get("paragraphs", []), ensure_ascii=False))
            for i, ch in enumerate(chapters)
        ]
        con.executemany(
            "INSERT INTO chapters(book_id, idx, title, paragraphs) VALUES(?,?,?,?)", rows)
        con.execute(
            "UPDATE books SET title=?, creator=?, path=?, chapters=?,"
            " imported_at=?, book_uid=? WHERE id=?",
            (meta.get("title", ""), meta.get("creator", ""), meta.get("path", ""),
             len(chapters), time.time(), meta.get("book_uid"), book_id))
        con.commit()
    finally:
        con.close()


def get_chapters(db_path, book_id, with_paragraphs=False):
    con = _con(db_path)
    try:
        cols = "book_id, idx, title, paragraphs" if with_paragraphs else "book_id, idx, title"
        rows = con.execute(
            "SELECT %s FROM chapters WHERE book_id=? ORDER BY idx" % cols,
            (book_id,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            if with_paragraphs:
                d["paragraphs"] = json.loads(d.get("paragraphs") or "[]")
            out.append(d)
        return out
    finally:
        con.close()


def get_package(db_path, book_id):
    book = get_book(db_path, book_id)
    if not book:
        return None
    return {"book": book, "chapters": get_chapters(db_path, book_id, True)}


def delete_book(db_path, book_id):
    con = _con(db_path)
    try:
        con.execute("DELETE FROM chapters WHERE book_id=?", (book_id,))
        con.execute("DELETE FROM annotations WHERE book_id=?", (book_id,))
        con.execute("DELETE FROM progress WHERE book_id=?", (book_id,))
        con.execute("DELETE FROM audio WHERE book_id=?", (book_id,))
        con.execute("DELETE FROM books WHERE id=?", (book_id,))
        con.commit()
    finally:
        con.close()


def add_annotation(db_path, a):
    """同书/章/段/范围/样式 只保留一条，重复添加直接返回已有 id。"""
    con = _con(db_path)
    try:
        dup = con.execute(
            "SELECT id FROM annotations WHERE book_id=? AND chapter=? AND para=?"
            " AND start=? AND end=? AND style=? AND deleted=0",
            (a["book_id"], a["chapter"], a["para"], a["start"], a["end"],
             a.get("style", "highlight")),
        ).fetchone()
        if dup:
            return dup["id"]

        now = time.time()
        cur = con.execute(
            "INSERT INTO annotations(uuid, book_id, chapter, para, start, end,"
            " style, note, quote, created_at, updated_at, deleted)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,0)",
            (a.get("uuid") or uuid.uuid4().hex, a["book_id"], a["chapter"],
             a["para"], a["start"], a["end"], a.get("style", "highlight"),
             a.get("note", ""), a.get("quote", ""), now,
             a.get("updated_at") or now),
        )
        con.commit()
        return cur.lastrowid
    finally:
        con.close()


def list_annotations(db_path, book_id, chapter=None):
    con = _con(db_path)
    try:
        if chapter is None:
            rows = con.execute(
                "SELECT * FROM annotations WHERE book_id=? ORDER BY chapter, para, start",
                (book_id,)).fetchall()
        else:
            rows = con.execute(
                "SELECT * FROM annotations WHERE book_id=? AND chapter=?"
                " ORDER BY para, start", (book_id, chapter)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def delete_annotation(db_path, ann_id):
    """软删除：留一条 deleted=1 的记录，好同步给另一端。"""
    con = _con(db_path)
    try:
        con.execute("UPDATE annotations SET deleted=1, updated_at=? WHERE id=?",
                    (time.time(), ann_id))
        con.commit()
    finally:
        con.close()


def delete_annotations_in_range(db_path, book_id, chapter, para, start, end):
    """把某段范围内所有标记（含部分重叠）软删除。"""
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT id FROM annotations WHERE book_id=? AND chapter=? AND para=?"
            " AND deleted=0 AND start < ? AND end > ?",
            (book_id, chapter, para, end, start),
        ).fetchall()
        now = time.time()
        for r in rows:
            con.execute(
                "UPDATE annotations SET deleted=1, updated_at=? WHERE id=?",
                (now, r["id"]))
        con.commit()
        return [r["id"] for r in rows]
    finally:
        con.close()


def update_annotation_note(db_path, ann_id, note):
    con = _con(db_path)
    try:
        con.execute("UPDATE annotations SET note=?, updated_at=? WHERE id=?",
                    (note, time.time(), ann_id))
        con.commit()
    finally:
        con.close()


def set_progress(db_path, book_id, chapter, para, sentence):
    con = _con(db_path)
    try:
        con.execute(
            "INSERT INTO progress(book_id, chapter, para, sentence, updated_at)"
            " VALUES(?,?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET"
            " chapter=excluded.chapter, para=excluded.para,"
            " sentence=excluded.sentence, updated_at=excluded.updated_at",
            (book_id, chapter, para, sentence, time.time()),
        )
        con.commit()
    finally:
        con.close()


def get_progress(db_path, book_id):
    con = _con(db_path)
    try:
        row = con.execute("SELECT * FROM progress WHERE book_id=?", (book_id,)).fetchone()
        return dict(row) if row else None
    finally:
        con.close()


def delete_chapter_annotations(db_path, book_id, chapter):
    """清空某一章的所有标记。"""
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT id FROM annotations WHERE book_id=? AND chapter=? AND deleted=0",
            (book_id, chapter)).fetchall()
        now = time.time()
        for r in rows:
            con.execute(
                "UPDATE annotations SET deleted=1, updated_at=? WHERE id=?",
                (now, r["id"]))
        con.commit()
        return len(rows)
    finally:
        con.close()


# ---------------------------------------------------------------- 同步
def upsert_annotation(db_path, a):
    """按 uuid 合并：不存在就插，存在则 updated_at 新的赢。"""
    uid = a.get("uuid")
    if not uid:
        return None
    con = _con(db_path)
    try:
        now = time.time()
        row = con.execute(
            "SELECT id, updated_at FROM annotations WHERE uuid=?", (uid,)).fetchone()
        if row is None:
            cur = con.execute(
                "INSERT INTO annotations(uuid, book_id, chapter, para, start, end,"
                " style, note, quote, created_at, updated_at, deleted)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (uid, a.get("book_id", 0), a.get("chapter", 0), a.get("para", 0),
                 a.get("start", 0), a.get("end", 0), a.get("style", "highlight"),
                 a.get("note", ""), a.get("quote", ""),
                 a.get("created_at") or now, a.get("updated_at") or now,
                 int(a.get("deleted") or 0)),
            )
            con.commit()
            return cur.lastrowid
        if (a.get("updated_at") or 0) > (row["updated_at"] or 0):
            con.execute(
                "UPDATE annotations SET chapter=?, para=?, start=?, end=?, style=?,"
                " note=?, quote=?, updated_at=?, deleted=? WHERE id=?",
                (a.get("chapter", 0), a.get("para", 0), a.get("start", 0),
                 a.get("end", 0), a.get("style", "highlight"), a.get("note", ""),
                 a.get("quote", ""), a.get("updated_at") or now,
                 int(a.get("deleted") or 0), row["id"]),
            )
            con.commit()
        return row["id"]
    finally:
        con.close()


def changes_since(db_path, ts):
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT uuid, book_id, chapter, para, start, end, style, note, quote,"
            " created_at, updated_at, deleted FROM annotations"
            " WHERE updated_at > ?", (ts,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def upsert_progress(db_path, p):
    con = _con(db_path)
    try:
        row = con.execute(
            "SELECT updated_at FROM progress WHERE book_id=?",
            (p.get("book_id"),)).fetchone()
        if row is None or (p.get("updated_at") or 0) > (row["updated_at"] or 0):
            con.execute(
                "INSERT INTO progress(book_id, chapter, para, sentence, updated_at)"
                " VALUES(?,?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET"
                " chapter=excluded.chapter, para=excluded.para,"
                " sentence=excluded.sentence, updated_at=excluded.updated_at",
                (p.get("book_id"), p.get("chapter", 0), p.get("para", 0),
                 p.get("sentence", 0), p.get("updated_at") or time.time()),
            )
            con.commit()
    finally:
        con.close()


def progress_since(db_path, ts):
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT book_id, chapter, para, sentence, updated_at FROM progress"
            " WHERE updated_at > ?", (ts,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


# ---------------------------------------------------------------- 随笔（侧栏长批注）
def list_notes(db_path, book_id, chapter=None):
    con = _con(db_path)
    try:
        if chapter is None:
            rows = con.execute(
                "SELECT * FROM book_notes WHERE book_id=? AND deleted=0"
                " ORDER BY chapter, id", (book_id,)).fetchall()
        else:
            rows = con.execute(
                "SELECT * FROM book_notes WHERE book_id=? AND chapter=? AND deleted=0"
                " ORDER BY id", (book_id, chapter)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def add_note(db_path, n):
    con = _con(db_path)
    try:
        now = time.time()
        cur = con.execute(
            "INSERT INTO book_notes(uuid, book_id, chapter, content, created_at,"
            " updated_at, deleted) VALUES(?,?,?,?,?,?,0)",
            (n.get("uuid") or uuid.uuid4().hex, n["book_id"],
             n.get("chapter", 0), n.get("content", ""), now,
             n.get("updated_at") or now),
        )
        con.commit()
        return cur.lastrowid
    finally:
        con.close()


def update_note(db_path, note_id, content):
    con = _con(db_path)
    try:
        con.execute("UPDATE book_notes SET content=?, updated_at=? WHERE id=?",
                    (content, time.time(), note_id))
        con.commit()
    finally:
        con.close()


def delete_note(db_path, note_id):
    con = _con(db_path)
    try:
        con.execute("UPDATE book_notes SET deleted=1, updated_at=? WHERE id=?",
                    (time.time(), note_id))
        con.commit()
    finally:
        con.close()


def upsert_note(db_path, n):
    uid = n.get("uuid")
    if not uid:
        return None
    con = _con(db_path)
    try:
        now = time.time()
        row = con.execute(
            "SELECT id, updated_at FROM book_notes WHERE uuid=?", (uid,)).fetchone()
        if row is None:
            cur = con.execute(
                "INSERT INTO book_notes(uuid, book_id, chapter, content,"
                " created_at, updated_at, deleted) VALUES(?,?,?,?,?,?,?)",
                (uid, n.get("book_id", 0), n.get("chapter", 0),
                 n.get("content", ""), n.get("created_at") or now,
                 n.get("updated_at") or now, int(n.get("deleted") or 0)),
            )
            con.commit()
            return cur.lastrowid
        if (n.get("updated_at") or 0) > (row["updated_at"] or 0):
            con.execute(
                "UPDATE book_notes SET chapter=?, content=?, updated_at=?,"
                " deleted=? WHERE id=?",
                (n.get("chapter", 0), n.get("content", ""),
                 n.get("updated_at") or now, int(n.get("deleted") or 0), row["id"]),
            )
            con.commit()
        return row["id"]
    finally:
        con.close()


def notes_since(db_path, ts):
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT uuid, book_id, chapter, content, created_at, updated_at, deleted"
            " FROM book_notes WHERE updated_at > ?", (ts,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


# ---------------------------------------------------------------- 书签（段落级）
def list_bookmarks(db_path, book_id):
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT * FROM bookmarks WHERE book_id=? AND deleted=0"
            " ORDER BY chapter, para, id", (book_id,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def add_bookmark(db_path, b):
    """同一段重复加书签时直接返回已有的那条，不产生重复。"""
    con = _con(db_path)
    try:
        dup = con.execute(
            "SELECT id FROM bookmarks WHERE book_id=? AND chapter=? AND para=?"
            " AND deleted=0",
            (b["book_id"], b["chapter"], b["para"])).fetchone()
        if dup:
            return dup["id"]
        now = time.time()
        cur = con.execute(
            "INSERT INTO bookmarks(uuid, book_id, chapter, para, excerpt,"
            " created_at, updated_at, deleted) VALUES(?,?,?,?,?,?,?,0)",
            (b.get("uuid") or uuid.uuid4().hex, b["book_id"], b["chapter"],
             b["para"], b.get("excerpt", ""), now,
             b.get("updated_at") or now),
        )
        con.commit()
        return cur.lastrowid
    finally:
        con.close()


def delete_bookmark(db_path, bookmark_id):
    """软删除：留一条 deleted=1，好同步给另一端。"""
    con = _con(db_path)
    try:
        con.execute("UPDATE bookmarks SET deleted=1, updated_at=? WHERE id=?",
                    (time.time(), bookmark_id))
        con.commit()
    finally:
        con.close()


def upsert_bookmark(db_path, b):
    uid = b.get("uuid")
    if not uid:
        return None
    con = _con(db_path)
    try:
        now = time.time()
        row = con.execute(
            "SELECT id, updated_at FROM bookmarks WHERE uuid=?", (uid,)).fetchone()
        if row is None:
            cur = con.execute(
                "INSERT INTO bookmarks(uuid, book_id, chapter, para, excerpt,"
                " created_at, updated_at, deleted) VALUES(?,?,?,?,?,?,?,?)",
                (uid, b.get("book_id", 0), b.get("chapter", 0), b.get("para", 0),
                 b.get("excerpt", ""), b.get("created_at") or now,
                 b.get("updated_at") or now, int(b.get("deleted") or 0)),
            )
            con.commit()
            return cur.lastrowid
        if (b.get("updated_at") or 0) > (row["updated_at"] or 0):
            con.execute(
                "UPDATE bookmarks SET chapter=?, para=?, excerpt=?, updated_at=?,"
                " deleted=? WHERE id=?",
                (b.get("chapter", 0), b.get("para", 0), b.get("excerpt", ""),
                 b.get("updated_at") or now, int(b.get("deleted") or 0), row["id"]),
            )
            con.commit()
        return row["id"]
    finally:
        con.close()


def bookmarks_since(db_path, ts):
    con = _con(db_path)
    try:
        rows = con.execute(
            "SELECT uuid, book_id, chapter, para, excerpt, created_at, updated_at,"
            " deleted FROM bookmarks WHERE updated_at > ?", (ts,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def get_audio(db_path, book_id, chapter, sent):
    con = _con(db_path)
    try:
        row = con.execute(
            "SELECT * FROM audio WHERE book_id=? AND chapter=? AND sent=?",
            (book_id, chapter, sent)).fetchone()
        return dict(row) if row else None
    finally:
        con.close()


def put_audio(db_path, book_id, chapter, sent, path, duration):
    con = _con(db_path)
    try:
        con.execute(
            "INSERT INTO audio(book_id, chapter, sent, path, duration) VALUES(?,?,?,?,?)"
            " ON CONFLICT(book_id, chapter, sent) DO UPDATE SET"
            " path=excluded.path, duration=excluded.duration",
            (book_id, chapter, sent, path, duration),
        )
        con.commit()
    finally:
        con.close()
