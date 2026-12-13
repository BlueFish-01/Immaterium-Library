# -*- coding: utf-8 -*-
"""RTF 实测：GPT-SoVITS 合成约 180 字中文的耗时 vs 音频时长。

RTF = 合成耗时 / 音频时长。RTF < 1 表示合成比朗读快（流式播放可行），
RTF > 1 表示会断流（需要预生成）。
"""
import io
import json
import time
import urllib.request
import wave

API = "http://127.0.0.1:9880"
REF = r"D:\Tools\ReadingStudio\refs\讲书语气切片.wav"

TEXT = (
    "夜色从窗缝里渗进来，像一层薄薄的墨。他坐在旧书桌前，"
    "把那本卷了边的书翻到折角的那一页，指腹压在纸面上，"
    "能摸到多年前留下的铅笔划痕。远处有火车经过，声音闷闷的，隔着雨。"
    "他想，人这一生大概就是这样，把读过的字忘掉，把划过的线留下，"
    "然后在某个失眠的夜里，忽然想起某一句曾经不肯放过的句子。"
)

PAYLOAD = {
    "text": TEXT,
    "text_lang": "zh",
    "ref_audio_path": REF,
    "prompt_lang": "ja",
    "prompt_text": "",
    "top_k": 15,
    "top_p": 1.0,
    "temperature": 1.0,
    "text_split_method": "cut0",
    "batch_size": 1,
    "speed_factor": 0.95,
    "seed": -1,
    "repetition_penalty": 1.35,
    "media_type": "wav",
    "streaming_mode": False,
}


def call():
    body = json.dumps(PAYLOAD, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        API + "/tts",
        data=body,
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=600) as r:
        data = r.read()
    dt = time.perf_counter() - t0
    with wave.open(io.BytesIO(data), "rb") as w:
        dur = w.getnframes() / float(w.getframerate() or 1)
    return dt, dur, len(data)


def main():
    print("text chars:", len(TEXT))
    print("--- warmup ---", flush=True)
    dt, dur, n = call()
    print("warmup  synth=%.2fs  audio=%.2fs  bytes=%d" % (dt, dur, n), flush=True)
    for i in range(1, 4):
        dt, dur, n = call()
        rtf = dt / dur if dur else 0
        print(
            "run%d    synth=%.2fs  audio=%.2fs  RTF=%.3f  bytes=%d"
            % (i, dt, dur, rtf, n),
            flush=True,
        )


if __name__ == "__main__":
    main()
