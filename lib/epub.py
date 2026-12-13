# -*- coding: utf-8 -*-
"""EPUB 解析：epub -> {title, creator, cover, chapters, images}。

零第三方依赖：zipfile + xml.etree + html.parser。

章节结构::

    {"title": "第一章", "paragraphs": [{"text": "...", "heading": false}, ...]}
"""

from __future__ import annotations

import os
import posixpath
import re
import zipfile
from html.parser import HTMLParser
from xml.etree import ElementTree as ET

OPF_NS = "{http://www.idpf.org/2007/opf}"
DC_NS = "{http://purl.org/dc/elements/1.1/}"
CONTAINER_NS = "{urn:oasis:names:tc:opendocument:xmlns:container}"

BLOCK_TAGS = {
    "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote",
    "section", "article", "figcaption", "td", "th", "pre", "dd", "dt", "tr",
}
HEADING_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
SKIP_TAGS = {"script", "style", "head", "title", "nav", "svg", "math", "noscript"}

_SENT_SPLIT = re.compile(r"(?<=[。！？!?…])")
_SENT_HARD = re.compile(r"(?<=[，,、；;：:])")


class _Extractor(HTMLParser):
    """把 XHTML 拆成 (tag, text) 块序列。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []
        self._skip = 0
        self._buf = []
        self._tag = None
        self.doc_title = []
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag == "title":
            self._in_title = True
            return
        if tag in SKIP_TAGS:
            self._skip += 1
            return
        if self._skip:
            return
        if tag in BLOCK_TAGS:
            self._flush()
            self._tag = tag
        elif tag == "br":
            self._buf.append("\n")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag == "title":
            self._in_title = False
            return
        if tag in SKIP_TAGS:
            if self._skip:
                self._skip -= 1
            return
        if self._skip:
            return
        if tag in BLOCK_TAGS:
            self._flush()

    def handle_data(self, data):
        if self._in_title:
            self.doc_title.append(data)
            return
        if self._skip:
            return
        self._buf.append(data)

    def _flush(self):
        raw = "".join(self._buf)
        self._buf = []
        tag, self._tag = self._tag, None
        if not raw.strip():
            return
        text = raw.replace("\u00a0", " ")
        text = re.sub(r"[ \t\r\f\v]+", " ", text)
        text = re.sub(r" *\n *", "\n", text)
        text = re.sub(r"\n{2,}", "\n", text).strip()
        if text:
            self.blocks.append((tag or "p", text))


def split_sentences(text, max_len=180):
    """把一段文本切成句子；过长时在逗号处再切。"""
    out = []
    for chunk in _SENT_SPLIT.split(text):
        chunk = chunk.strip()
        if not chunk:
            continue
        while len(chunk) > max_len:
            cut = 0
            for m in _SENT_HARD.finditer(chunk):
                if m.end() <= max_len:
                    cut = m.end()
                else:
                    break
            if cut <= 0:
                cut = max_len
            out.append(chunk[:cut].strip())
            chunk = chunk[cut:].strip()
        if chunk:
            out.append(chunk)
    return out


def _local(tag):
    """去掉命名空间前缀，只留本地名。
    兼容某些生成器把 xmlns 写成 mlns 的残次 OPF。
    """
    return tag.rsplit("}", 1)[-1]


def _iter_local(root, name):
    for el in root.iter():
        if _local(el.tag) == name:
            yield el


def _find_opf(z):
    try:
        data = z.read("META-INF/container.xml")
    except KeyError:
        raise ValueError("不是有效的 EPUB：缺少 META-INF/container.xml")
    root = ET.fromstring(data)
    for rf in _iter_local(root, "rootfile"):
        p = rf.get("full-path")
        if p:
            return p
    raise ValueError("container.xml 里没有 rootfile")


def _join(base, href):
    return posixpath.normpath(posixpath.join(base, href)).lstrip("/")


def _text_of(root, name):
    for el in _iter_local(root, name):
        t = "".join(el.itertext()).strip()
        if t:
            return t
    return ""


def parse_epub(path):
    with zipfile.ZipFile(path) as z:
        opf_path = _find_opf(z)
        base = posixpath.dirname(opf_path)
        root = ET.fromstring(z.read(opf_path))

        title = _text_of(root, "title") or os.path.splitext(
            os.path.basename(path))[0]
        creator = _text_of(root, "creator")
        identifier = _text_of(root, "identifier")

        manifest = {}
        cover = None
        for item in _iter_local(root, "item"):
            iid = item.get("id")
            href = item.get("href")
            if not iid or not href:
                continue
            full = _join(base, href)
            mt = item.get("media-type", "")
            props = item.get("properties", "") or ""
            manifest[iid] = {"href": full, "media_type": mt, "properties": props}
            if "cover-image" in props and cover is None:
                cover = full

        images = {}
        for info in manifest.values():
            if info["media_type"].startswith("image/"):
                try:
                    images[info["href"]] = z.read(info["href"])
                except KeyError:
                    pass

        if cover is None:
            for meta in _iter_local(root, "meta"):
                if meta.get("name") == "cover":
                    cid = meta.get("content")
                    mi = manifest.get(cid)
                    if mi and mi["media_type"].startswith("image/"):
                        cover = mi["href"]
                    break

        spine = []
        for ref in _iter_local(root, "itemref"):
            iid = ref.get("idref")
            if iid:
                spine.append(iid)

        chapters = []
        for iid in spine:
            info = manifest.get(iid)
            if not info:
                continue
            if info["media_type"] not in ("application/xhtml+xml", "text/html"):
                continue
            try:
                data = z.read(info["href"])
            except KeyError:
                continue
            chap = _parse_chapter(data, info["href"])
            if chap["paragraphs"]:
                chapters.append(chap)

    return {
        "title": title,
        "creator": creator,
        "identifier": identifier,
        "cover": cover,
        "chapters": chapters,
        "images": images,
    }


def _parse_chapter(data, href):
    text = None
    for enc in ("utf-8", "gb18030"):
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = data.decode("utf-8", "replace")

    ext = _Extractor()
    try:
        ext.feed(text)
        ext.close()
    except Exception:
        pass

    paragraphs = []
    title = ""
    for tag, t in ext.blocks:
        heading = tag in HEADING_TAGS
        if heading and not title:
            title = t
        paragraphs.append({"text": t, "heading": heading})

    if not title:
        title = "".join(ext.doc_title).strip()
    if not title:
        title = re.sub(r"\.[^.]+$", "", posixpath.basename(href))

    # 有些书把 Unknown / 未知 / Untitled 当章节名写死，统一当无名
    # 注意：不把「无题」算进来，那可能真是章节名
    if title.strip().lower() in ("unknown", "未知", "untitled", "null", "none"):
        title = ""

    return {"title": title, "paragraphs": paragraphs}
