"""Read only the guild's chunk stamps and block geometry on an offline Paper copy."""
import argparse
import io
from pathlib import Path
import zlib

import nbtlib
from audit import check
from preflight import read
from survey import World


def verify(atlas, overworld):
    digest, _, zones = read(atlas)
    chunks = {(cx, cz) for _, (x, _, z, xx, _, zz), _ in zones
              for cx in range(x // 16, xx // 16 + 1)
              for cz in range(z // 16, zz // 16 + 1)}
    if not chunks:
        raise ValueError("empty district archive")
    world = World(overworld, optional=True)
    missing = []
    for cx, cz in sorted(chunks):
        raw = world.raw(cx, cz)
        if raw is None:
            missing.append((cx, cz))
            continue
        nbt = nbtlib.File.parse(io.BytesIO(zlib.decompress(raw)))
        stamp = nbt.get("ChunkBukkitValues", {}).get("qidengguild:atlas")
        if (int(nbt["xPos"]), int(nbt["zPos"])) != (cx, cz) or str(stamp) != digest:
            missing.append((cx, cz))
    if missing:
        raise ValueError(f"{len(missing)} missing or mismatched chunks, first 5: {missing[:5]}")
    print(f"PASS {len(chunks)} district chunk stamps match {digest}", flush=True)
    check(overworld)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("atlas", type=Path)
    parser.add_argument("overworld", type=Path)
    args = parser.parse_args()
    verify(args.atlas, args.overworld)
