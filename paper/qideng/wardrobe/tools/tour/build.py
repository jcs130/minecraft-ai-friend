"""Assemble a local listening guide from reviewed captures and synthetic clips."""
import argparse
import base64
import io
from pathlib import Path
import re
import struct
import wave

HERE = Path(__file__).resolve().parent
PLAIN = ("shot-base.png", "shot-folk.png")
MODELS = ("shot-peertown.png", "shot-peertrade.png", "shot-skybio.png")
VOICES = ("linxi", "suli", "vera", "mia", "barton", "allen")


def read_sample(path, maximum):
    # Do not collect an entire test directory. It may contain account information.
    with path.open("rb") as source:
        raw = source.read(maximum + 1)
    if not raw or len(raw) > maximum:
        raise ValueError(f"Empty or oversized input: {path.name}")
    return raw


def image(path):
    raw = read_sample(path, 5 * 1024 * 1024)
    if (raw[:8] != b"\x89PNG\r\n\x1a\n" or raw[12:16] != b"IHDR"
            or raw[16:24] != struct.pack(">II", 1100, 680)):
        raise ValueError(f"Expected a 1100 by 680 PNG capture: {path.name}")
    return raw


def sound(path):
    raw = read_sample(path, 2 * 1024 * 1024)
    with wave.open(io.BytesIO(raw), "rb") as sample:
        frames = sample.getnframes()
        if (sample.getnchannels() != 1 or sample.getsampwidth() != 2
                or sample.getframerate() != 48000 or not 0 < frames <= 480000
                or len(sample.readframes(frames)) != frames * 2):
            raise ValueError(f"Expected one short 48 kHz mono PCM16 clip: {path.name}")
    return raw


def build(vanilla, ysm, voices, destination, links=False):
    if destination.suffix.lower() != ".html":
        raise ValueError("Use an HTML output path")
    page = (HERE / "tour.html").read_text("utf8")
    if links:
        for name in re.findall(r'href="([^"]+)"', page):
            if not (destination.parent / name).is_file():
                raise FileNotFoundError(name)
        page = page.replace("@@LINKS@@", "顶部三份导览需放在同一目录。")
    else:
        page = re.sub(r"<nav\b.*?</nav>", "", page, flags=re.S).replace("@@LINKS@@", "")
    captures = [image(vanilla / name) for name in PLAIN]
    captures.extend(image(ysm / name) for name in MODELS)
    demos = [sound(voices / (name + ".wav")) for name in VOICES]
    for prefix, mime, inputs in (("PHOTO", "image/png", captures), ("VOICE", "audio/wav", demos)):
        for i, raw in enumerate(inputs):
            marker = f"@@{prefix}{i}@@"
            if page.count(marker) != 1:
                raise ValueError(f"Missing or duplicated slot: {marker}")
            page = page.replace(marker, f"data:{mime};base64," + base64.b64encode(raw).decode("ascii"))
    encoded = re.findall(r'src="data:(?:image/png|audio/wav);base64,([^"]+)"', page)
    if "@@" in page or [base64.b64decode(s, validate=True) for s in encoded] != captures + demos:
        raise ValueError("Asset round trip failed")
    with destination.open("x", encoding="utf8", newline="\n") as handle:
        handle.write(page)
    print(f"Verified {len(captures)} shots, {len(demos)} clips, local guide written")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("vanilla", "ysm", "voices", "out"):
        parser.add_argument("--" + field, type=Path, required=True)
    parser.add_argument("--links", action="store_true", help="Link the three existing local guides")
    args = parser.parse_args()
    build(args.vanilla, args.ysm, args.voices, args.out, args.links)
