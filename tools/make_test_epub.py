# -*- coding: utf-8 -*-
"""生成一本用于测试管线的最小 EPUB。"""

import os
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "sample.epub")

CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"""

OPF = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>夜行记</dc:title>
    <dc:creator>测试作者</dc:creator>
    <dc:identifier id="bookid">test-001</dc:identifier>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>"""

CH1 = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第一章</title></head>
<body>
<h1>第一章 雨</h1>
<p>夜色从窗缝里渗进来，像一层薄薄的墨。他坐在旧书桌前，把那本卷了边的书翻到折角的那一页，指腹压在纸面上，能摸到多年前留下的铅笔划痕。</p>
<p>远处有火车经过，声音闷闷的，隔着雨。他想，人这一生大概就是这样，把读过的字忘掉，把划过的线留下。</p>
<p>然后在某个失眠的夜里，忽然想起某一句曾经不肯放过的句子。</p>
<p>他合上书，关了灯。黑暗里只剩雨声，一遍一遍地敲着窗玻璃。</p>
</body>
</html>"""

CH2 = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第二章</title></head>
<body>
<h1>第二章 灯</h1>
<p>第二天傍晚，他又坐在那张桌子前。台灯是旧的，灯罩边缘有一圈烧焦的痕迹。</p>
<p>他翻开另一本书，扉页上有一行褪色的字：“给所有睡不着的夜晚。”</p>
<p>他忽然笑了。原来很多年前，也有人在这本书里留下过东西。</p>
<p>窗外的雨停了。远处传来隐约的汽笛声，像某种迟到的回答。</p>
</body>
</html>"""


def main():
    with zipfile.ZipFile(OUT, "w") as z:
        # mimetype 必须是第一个，且不压缩
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", CONTAINER, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/content.opf", OPF, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/ch1.xhtml", CH1, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/ch2.xhtml", CH2, compress_type=zipfile.ZIP_DEFLATED)
    print("wrote", OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
