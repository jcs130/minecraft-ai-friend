"""Offline process smoke test. Uses only synthesized speech, held in memory."""

import argparse
import base64
import hashlib
from pathlib import Path
import re
import subprocess
import time

LINES = {
    "linxi": "你好，欢迎来到栖灯云城。",
    "suli": "今天想喝一杯热茶吗？",
    "vera": "欢迎来到档案馆。",
    "mia": "今天的委托已经准备好了。",
    "barton": "你的装备已经修好了。",
    "allen": "准备好参加挑战了吗？",
}


def exchange(python, mode, directory, requests):
    command = [python, "-I", "-B", Path(__file__).with_name("server.py"), mode, directory]
    start = time.perf_counter()
    proc = subprocess.run(command, input=b"\r\n".join(requests) + b"\r\n",
                          stdout=subprocess.PIPE, check=True, timeout=120)
    lines = proc.stdout.splitlines()
    if len(lines) != len(requests):
        raise RuntimeError(f"{mode} reply count mismatch")
    print(f"{mode} requests={len(lines)} seconds={time.perf_counter() - start:.2f}")
    return lines


def tts_line(role, sentence):
    return role.encode("ascii") + b" " + base64.b64encode(sentence.encode())


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--qiandeng", action="store_true", help="require local NPC codes")
    for arg in ("asr_python", "asr_models", "tts_python", "tts_models"):
        ap.add_argument(arg, type=Path)
    args = ap.parse_args()
    negative = [b"", b"linxi ", b"other YWFh", b"vera @@==", b"vera /w==",
                b"linxi  YWFh", b"mia " + b"a" * 62000]
    tests = [tts_line(role, line) for role, line in LINES.items()]
    tests += [tts_line(role, "你好，欢迎来到云城。") for role in LINES]
    tests.append(tts_line("linxi", "下午好，欢迎来到云城。你可以到南边的码头喝茶，或者到东边的擂台报名参加比武。" * 4))
    mode = "tts-qiandeng" if args.qiandeng else "tts"
    replies = exchange(args.tts_python, mode, args.tts_models, negative + tests)
    if replies[:len(negative)] != [b"-"] * len(negative):
        raise RuntimeError("TTS accepted invalid data")
    samples = [base64.b64decode(x, validate=True) for x in replies[len(negative):]]
    if any(not 19200 <= len(x) <= 576000 or len(x) % 2 for x in samples):
        raise RuntimeError("bad PCM length")
    voices = {hashlib.sha256(x).digest() for x in samples[len(LINES):-1]}
    if len(voices) != len(LINES):
        raise RuntimeError("identical output for different delivery profiles")
    negative = [b"", b"!@#$", b"a" * 3600000]
    negative += [base64.b64encode(bytes(n)) for n in (576000, 576002, 20001, 540)]
    samples[-1] = samples[-1].ljust(576000, b"\0")
    replies = exchange(args.asr_python, "asr", args.asr_models,
                       negative + [base64.b64encode(s) for s in samples])
    if replies[:len(negative)] != [b"-"] * len(negative):
        raise RuntimeError("ASR accepted invalid data")
    texts = [base64.b64decode(x, validate=True).decode() for x in replies[len(negative):]]
    if any(not re.search(r"[\u4e00-\u9fff]", x) for x in texts):
        raise RuntimeError("missing Mandarin transcript")
    exact = sum(re.sub(r"\W", "", a) == b for a, b in zip(LINES.values(), texts))
    if exact < 3:
        raise RuntimeError("fewer than three role lines matched after punctuation removal")
    print(f"OK roles={len(voices)} exact={exact}/6 rejections=14 boundary=6s")


if __name__ == "__main__":
    main()
