"""Exercise each approved speaker and branch route with a fixed synthetic sentence, offline."""
import argparse
import base64
from difflib import SequenceMatcher
from hashlib import sha256
import os
from pathlib import Path
import re
import wave

import server
from check import exchange, tts_line


def routes():
    roles, branches, digests = server.catalog()
    samples = dict(roles)
    for shop, pool in branches.items():
        for i, voice in enumerate(pool):
            samples[f"{shop}_{i:x}"] = voice
    assert len(samples) == len(digests) == len(set(samples.values()))
    return list(samples.items())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("home", type=Path)
    parser.add_argument("--samples", type=Path, help="new local directory for synthetic WAVs, never commit")
    parser.add_argument("--batch", type=int, default=12, choices=range(1, 25))
    args = parser.parse_args()
    home = args.home.resolve(strict=True)
    if len(server.load_cast(home / "tts")) != 111:
        raise ValueError("full private cast required")
    if args.samples:
        args.samples.mkdir()
    exe = "Scripts/python.exe" if os.name == "nt" else "bin/python"
    roster = routes()
    words = "早上好，今天想去哪儿走走？"
    target = re.sub(r"\W", "", words)
    unique, scores, seconds = set(), [], []
    for i in range(0, len(roster), args.batch):
        batch = roster[i:i+args.batch]
        requests = [tts_line(role, words) for role, _ in batch]
        raw = exchange(home/"tts-env"/exe, "tts-qiandeng", home/"tts", requests)
        heard = exchange(home/"asr-env"/exe, "asr", home/"asr", raw)
        for (role, alias), encoded, rec in zip(batch, raw, heard, strict=True):
            data = base64.b64decode(encoded, validate=True)
            digest = sha256(data).digest()
            if len(data) % 2 or not 19200 <= len(data) <= 576000 or digest in unique:
                raise ValueError("invalid or identical audio for " + role)
            unique.add(digest)
            seconds.append(len(data)/96000)
            text = "" if rec == b"-" else base64.b64decode(rec, validate=True).decode()
            score = SequenceMatcher(None, target, re.sub(r"\W", "", text)).ratio()
            scores.append(score)
            if score < .8:
                print("REVIEW", role, alias, round(score, 2))
            if args.samples:
                with wave.open(str(args.samples / (alias+".wav")), "wb") as wav:
                    wav.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
                    wav.writeframes(data)
        print("checked", len(unique), flush=True)
    print(f"PASS {len(unique)} distinct utterances, {min(seconds):.2f} to {max(seconds):.2f} seconds, "
          f"ASR similarity mean {sum(scores)/len(scores):.3f}, {sum(s>=.8 for s in scores)} at least 0.8")


if __name__ == "__main__":
    main()
