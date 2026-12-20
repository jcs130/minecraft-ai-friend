"""Export only the four parts of the former guild's approved public display."""
import argparse
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile
from room import SOURCE

PRINT = "878c6c0c68d697199de348876a4ef2f647a1cce42848f01131da05b1eb58228f"


def extract(source):
    if sha256(source.read_bytes()).hexdigest() != SOURCE:
        raise ValueError("unknown archive")
    with ZipFile(source) as z:
        tiles = [z.read(f"{n}.png") for n in range(4)]
    if [len(t) for t in tiles] != [186510, 154161, 298755, 324732]:
        raise ValueError("wrong tiles")
    raw = b"".join(tiles)
    if sha256(raw).hexdigest() != PRINT:
        raise ValueError("wrong exhibit")
    return raw


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    data = extract(args.archive)
    with args.output.open("xb") as out:
        out.write(data)
    print("PASS only four original exhibit PNGs", len(data), PRINT)
