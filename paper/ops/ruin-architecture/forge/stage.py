"""Emit new Anvil files in a new directory. Never overwrite originals or a previous build."""

import math
import zlib
from collections import defaultdict
from pathlib import Path

import nbtlib as nbt
import numpy as np

from .anvil import (
    AIR,
    Column,
    digest,
    extract,
    key,
    nbt_bytes,
    pack,
    properties,
    region_key,
    require,
    section_grid,
    slot,
    unpack,
)
from .landings import boards
from .model import PLACED_FLUID


def encode_state(k):
    name, props = k
    block = nbt.Compound({"Name": nbt.String("minecraft:" + name)})
    if props:
        block["Properties"] = nbt.Compound({k: nbt.String(v) for k, v in props})
    return block


def height_accept(blocks, kind, tile):
    m = tile[0]
    if m in AIR:
        return False
    if kind == "WORLD_SURFACE":
        return True
    require(m != "missing", "gap in column")
    if kind == "OCEAN_FLOOR" and m in PLACED_FLUID:
        return False
    if kind == "MOTION_BLOCKING_NO_LEAVES" and m.endswith("_leaves"):
        return False
    require(
        kind in ("OCEAN_FLOOR", "MOTION_BLOCKING_NO_LEAVES", "MOTION_BLOCKING"),
        "unknown heightmap",
    )
    return blocks.motion(tile)


def heights(blocks, data, edits, original):
    """Only columns changed at / above their old top may have their height recalculated."""
    columns = defaultdict(set)
    for x, y, z in edits:
        columns[x, z].add(y)
    for kind, values in list(data["Heightmaps"].items()):
        result = unpack(values, 256, 9)
        change = False
        for (x, z), ys in columns.items():
            i = (z & 15) * 16 + (x & 15)
            prev = int(result[i]) - 65
            if max(ys) < prev:
                continue
            new = next(
                (
                    y
                    for y in sorted(ys, reverse=True)
                    if y >= prev and height_accept(blocks, kind, edits[x, y, z])
                ),
                None,
            )
            if new is None:
                # The old top remains if it wasn't itself edited.
                new = prev
                if prev in ys:
                    while new >= -64 and not height_accept(
                        blocks, kind, edits.get((x, new, z)) or original.at(x, new, z)
                    ):
                        new -= 1
            if new != prev:
                require(-65 <= new < 320, "invalid height")
                result[i] = new + 65
                change = True
        if change:
            data["Heightmaps"][kind] = pack(result, 9)


def patch_chunk(blocks, blob, cx, cz, edits, world=None):
    raw, data = extract(blob, cx, cz)
    require(nbt_bytes(data) == raw, "lossy tag decoding, refusing rewrite")
    require(data.get("DataVersion") == 3955, "unexpected chunk version")
    original = Column(data)
    require(
        set(data["Heightmaps"])
        == {
            "WORLD_SURFACE",
            "OCEAN_FLOOR",
            "MOTION_BLOCKING",
            "MOTION_BLOCKING_NO_LEAVES",
        },
        "unexpected column map",
    )
    require(
        original.full and not set(edits).intersection(original.fixed),
        "not a safe chunk",
    )
    for p, sign in boards(world, edits).items():
        require(
            original.at(*p)[0] in AIR | {"fern", "short_grass"}
            and p not in original.objects,
            "occupied board",
        )
        data["block_entities"].append(sign)
    by_y = defaultdict(dict)
    for (x, y, z), state in edits.items():
        require(x // 16 == cx and z // 16 == cz, "wrong edit bucket")
        require(
            y // 16 in original.data and -64 <= y < 320, "missing or invalid section"
        )
        by_y[y // 16][y & 15, z & 15, x & 15] = state
    heights(blocks, data, edits, original)
    data.pop("isLightOn", None)
    for sec in data["sections"]:
        sec.pop("SkyLight", None)
        sec.pop("BlockLight", None)
        sy = int(sec["Y"])
        if sy not in by_y:
            continue
        st = sec["block_states"]
        idx = section_grid(st)
        known = {(key(b), properties(b)): i for i, b in enumerate(st["palette"])}
        for offset, state in sorted(by_y[sy].items()):
            if state not in known:
                known[state] = len(st["palette"])
                st["palette"].append(encode_state(state))
            idx[offset] = known[state]
        require(len(st["palette"]) <= 4096, "oversized block palette")
        if len(st["palette"]) == 1:
            st.pop("data", None)
        else:
            st["data"] = pack(idx, max(4, (len(st["palette"]) - 1).bit_length()))
    out = nbt_bytes(data)
    packet = zlib.compress(out, 5)
    count = math.ceil((len(packet) + 5) / 4096)
    require(0 < count < 256, "chunk would require external storage")
    record = (len(packet) + 1).to_bytes(4, "big") + b"\x02" + packet
    return record.ljust(4096 * count, b"\0"), digest(raw), digest(out)


def verify_chunk(blob, modified, cx, cz, edits, raw_hash, world=None):
    """Check every voxel, including ones absent from the proposed delta."""
    _, before = extract(blob, cx, cz)
    raw, after = extract(modified, cx, cz)
    require(digest(raw) == raw_hash, "chunk body changed between planning and output")
    # Only insert the fixed, non-interactive station markers. All existing
    # object NBT must compare byte for byte in its original order.
    for p, sign in reversed(list(boards(world, edits).items())):
        require(
            p not in Column(before).objects and bool(after["block_entities"]),
            "occupied or absent board",
        )
        require(
            nbt_bytes(after["block_entities"].pop()) == nbt_bytes(sign),
            "unexpected board data",
        )
    a, b = Column(before), Column(after)
    require(
        b.full
        and a.data.keys() == b.data.keys()
        and a.fixed == b.fixed
        and a.objects == b.objects,
        "chunk semantics",
    )
    # Compare untouched fields at every level, including section-local mod tags,
    # original palette compounds and biomes, which are outside the grid comparison.
    require("isLightOn" not in after, "stale light flag")
    before.pop("isLightOn", None)
    require(len(before["sections"]) == len(after["sections"]), "section count")
    for x, y in zip(before["sections"], after["sections"]):
        for name in ("BlockLight", "SkyLight"):
            require(name not in y, "stale section light")
            x.pop(name, None)
        for tag in (x, y):
            state = tag.get("block_states")
            if state is not None:
                state.pop("data", None)
        if x.get("block_states"):
            old = x["block_states"]["palette"]
            new = y["block_states"]["palette"]
            require(len(new) >= len(old), "block palette truncated")
            del new[len(old) :]
    coords = {(z & 15) * 16 + (x & 15) for x, y, z in edits}
    require(
        before["Heightmaps"].keys() == after["Heightmaps"].keys(),
        "heightmap list changed",
    )
    for name, encoded in before["Heightmaps"].items():
        old = unpack(encoded, 256, 9)
        new = unpack(after["Heightmaps"][name], 256, 9)
        require(
            all(i in coords for i in np.flatnonzero(old != new)),
            "unrelated column height changed",
        )
        require(not np.any(new > 384), "invalid column height")
    before.pop("Heightmaps")
    after.pop("Heightmaps")
    require(nbt_bytes(before) == nbt_bytes(after), "non-terrain tags changed")
    for sy, (states, index) in b.data.items():
        earlier, previous = a.data[sy]
        require(earlier == states[: len(earlier)], "previous palette shifted")
        for y, z, x in np.argwhere(previous != index):
            pos = (cx * 16 + int(x), sy * 16 + int(y), cz * 16 + int(z))
            require(pos in edits, "unexpected voxel change")
    for p, value in edits.items():
        require(b.at(*p) == value, "missing change")


def write_terrain(source, blocks, scenes, out):
    jobs = defaultdict(lambda: defaultdict(dict))
    for scene in scenes:
        for p, value in scene.cells.items():
            cx, cz = p[0] // 16, p[2] // 16
            reg = region_key(cx, cz)
            edits = jobs[scene.world, reg][cx, cz]
            require(p not in edits, f"overlap at {p}")
            edits[p] = value
    results = []
    for (world, keyname), chunks in sorted(jobs.items()):
        name = Path(world) / "region" / keyname
        orig = source.root / name
        blob = orig.read_bytes()
        require(len(blob) % 4096 == 0 and len(blob) >= 8192, "invalid region")
        modified = bytearray(blob)
        hashes = {}
        pos = set()
        for (cx, cz), edits in sorted(chunks.items()):
            record, prior, after = patch_chunk(blocks, blob, cx, cz, edits, world)
            i = slot(cx, cz)
            require(i not in pos, "duplicate slot")
            pos.add(i)
            # New chunks use fresh sectors. All untouched records remain byte-identical.
            address = len(modified) // 4096
            require(address < 1 << 24, "oversized region file")
            modified[i : i + 4] = ((address << 8) | (len(record) // 4096)).to_bytes(
                4, "big"
            )
            modified.extend(record)
            hashes[f"{cx},{cz}"] = {"old": prior, "new": after, "changed": len(edits)}
        dest = out / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as h:
            h.write(modified)
        new = dest.read_bytes()
        require(
            new == modified
            and new[4096 : len(blob)] == blob[4096:]
            and digest(blob) == digest(orig.read_bytes()),
            "inconsistent version or output",
        )
        require(
            all(
                new[i : i + 4] == blob[i : i + 4] or i in pos for i in range(0, 4096, 4)
            ),
            "unexpected chunk remap",
        )
        for (cx, cz), edits in sorted(chunks.items()):
            verify_chunk(blob, new, cx, cz, edits, hashes[f"{cx},{cz}"]["new"], world)
        results.append(
            {
                "path": name.as_posix(),
                "source": digest(blob),
                "candidate": digest(new),
                "chunks": hashes,
            }
        )
    return results
