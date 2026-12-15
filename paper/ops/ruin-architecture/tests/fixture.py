"""Build sanitized test terrain only. Supply an isolated test server/runtime separately."""

import argparse
import json
import math
import struct
import sys
import zlib
from collections import defaultdict
from pathlib import Path

import nbtlib as nbt
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from forge.anvil import WORLDS, digest, extract, nbt_bytes, region_key, require, slot
from forge.landings import TERMINALS


def control(site, entry):
    if site == "illager_camp":
        return [-1646, 64, -2547]
    if site == "sunken_dynasty":
        return [-263, 63, 384]
    x, y, z = entry
    return [x, y, z + 2]


def strip(chunk, dim):
    # Never copy installed sign text, item stacks, command NBT, ownership, scheduled
    # structures or entity data. The two new boards are reconstructed from source.
    keep = {
        "Status",
        "xPos",
        "yPos",
        "zPos",
        "LastUpdate",
        "InhabitedTime",
        "Heightmaps",
        "sections",
        "DataVersion",
        "isLightOn",
        "block_ticks",
        "fluid_ticks",
        "block_entities",
    }
    for key in list(chunk):
        if key not in keep:
            del chunk[key]
    chunk["structures"] = nbt.Compound(
        {"starts": nbt.Compound(), "References": nbt.Compound()}
    )
    for sec in chunk["sections"]:
        for k in list(sec):
            if k not in ("Y", "block_states", "biomes", "BlockLight", "SkyLight"):
                del sec[k]
    for i, obj in enumerate(chunk["block_entities"]):
        point = tuple(int(obj[k]) for k in "xyz")
        term = next(
            (t for t in TERMINALS.values() if dim == t.world and point == t.marker),
            None,
        )
        if term:
            require(nbt_bytes(term.record()) == nbt_bytes(obj), "test marker differs")
            chunk["block_entities"][i] = term.record()
        else:
            for key in list(obj):
                if key not in ("id", "x", "y", "z", "keepPacked"):
                    del obj[key]


def export(snapshot, stage, out):
    snapshot, stage = (Path(p).resolve(strict=True) for p in (snapshot, stage))
    out = Path(out).resolve()
    require(
        not out.exists()
        and not any(p == out or p in out.parents for p in (snapshot, stage)),
        "use a new, separate lab path",
    )
    require(
        not any((p / "server.properties").exists() for p in out.parents),
        "not inside a server",
    )
    meta = json.loads((stage / "review.json").read_text("utf8"))
    raw = (stage / "dungeons.yml").read_bytes()
    require(
        meta["config"] == digest(raw) and meta["stagedTerrain"] and meta["allSites"],
        "use all staged sites",
    )
    cfg = yaml.safe_load(raw)
    sites = cfg["sites"]
    ids = [r["id"] for r in meta["sites"]]
    require(
        len(ids) == len(sites) and set(ids) == set(sites), "incomplete test catalog"
    )
    index = {}
    need = defaultdict(set)
    approved = {}
    for site, d in sites.items():
        dim = d["world"]
        require(dim in WORLDS, "unknown world folder")
        m = index[site] = {
            "rooms": [r["center"] for r in d["rooms"]],
            "station": d["approach"]["entry"],
            "control": control(site, d["entry"]),
        }
        for x, y, z in [
            m["station"],
            m["control"],
            *m["rooms"],
            *(r["center"] for r in d.get("seal-room", ())),
        ]:
            for i in range((x - 26) // 16, (x + 26) // 16 + 1):
                for j in range((z - 26) // 16, (z + 26) // 16 + 1):
                    need[dim, region_key(i, j)].add((i, j))
    for row in meta["regions"]:
        dim, folder, name = row["path"].split("/")
        require(
            dim in WORLDS and folder == "region" and row["chunks"],
            "untrusted region path",
        )
        for raw_key in row["chunks"]:
            i, j = map(int, raw_key.split(","))
            require(name == region_key(i, j), "region identity")
            need[dim, name].add((i, j))
        approved[dim, name] = row["candidate"]
    out.mkdir(parents=True)
    count = 0
    for (dim, name), coordinates in sorted(need.items()):
        path = Path(dim) / "region" / name
        src = (stage if (dim, name) in approved else snapshot) / path
        if not src.is_file() and (dim, name) not in approved:
            continue
        blob = src.read_bytes()
        if (dim, name) in approved:
            require(digest(blob) == approved[dim, name], "unverified test region")
        buf = bytearray(8192)
        for i, j in sorted(coordinates):
            k = slot(i, j)
            data = extract(blob, i, j)
            if data is None:
                continue
            _, chunk = data
            if chunk.get("Status") != "minecraft:full":
                continue
            strip(chunk, dim)
            payload = zlib.compress(nbt_bytes(chunk), 3)
            record = struct.pack(">IB", len(payload) + 1, 2) + payload
            n = math.ceil(len(record) / 4096)
            require(n < 256, "test chunk too big")
            buf[k : k + 4] = struct.pack(">I", (len(buf) // 4096 << 8) | n)
            buf.extend(record.ljust(n * 4096, b"\0"))
            count += 1
        target = out / "game" / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(buf)
    target = out / "game/plugins/AgentFriend"
    target.mkdir(parents=True)
    (target / "dungeons.yml").write_bytes(raw)
    for name, data in (("index", index), ("next", cfg), ("review", meta)):
        (out / (name + ".json")).write_text(
            json.dumps(data, ensure_ascii=False), encoding="utf8"
        )
    print(count, "sanitized chunks and", len(index), "entrances")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for arg in ("snapshot", "stage", "out"):
        p.add_argument("--" + arg, required=True, type=Path)
    opts = p.parse_args()
    export(opts.snapshot, opts.stage, opts.out)
