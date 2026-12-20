"""Read-only edge checks for an approved qd18 atlas and an optional stopped test copy."""
import argparse
import io
from pathlib import Path
import zlib

import nbtlib
from preflight import read
from survey import World

MAP = "7f6fa999d4162179b4485569f67089e67e3d66dea9c74b3feea1462968854534"
CAMP = [-814, 65, -792, -768, 105, -752]
CHUNKS = {(-50, -50), (-49, -50), (-50, -47), (-49, -47), (-49, -48)}
ROWS = Path(__file__).resolve().parents[1] / "src/main/resources/camp_edges.tsv"


def state(s):
    """Paper saves compact default states. Compare explicit properties and defaults."""
    kind, _, fields = s.partition("[")
    properties = {
        "oak_fence": dict(east="false", west="false", north="false", south="false", waterlogged="false"),
        "oak_slab": dict(type="bottom", waterlogged="false"),
        "oak_stairs": dict(facing="north", half="bottom", shape="straight", waterlogged="false"),
        "grass_block": dict(snowy="false"),
    }.get(kind, {})
    if kind.endswith(("_log", "_wood")):
        properties["axis"] = "y"
    if fields:
        properties.update(part.split("=") for part in fields.rstrip("]").split(","))
    return kind, properties


def plan(path):
    digest, palette, zones = read(path)
    if digest != MAP or palette[0] != "air":
        raise ValueError("wrong district edition")
    (cells,) = (a for name, box, a in zones if name == "illager_camp" and box == CAMP)
    anchors, patch = {}, {}
    for line in ROWS.read_text("ascii").splitlines():
        if not line or line.startswith("#"):
            continue
        *values, name = line.split("\t")
        x0, x1, y0, y1, z, index = map(int, values)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                p = (x, y, z)
                if p in anchors or p in patch or not all(CAMP[i] <= p[i] <= CAMP[i+3] for i in range(3)):
                    raise ValueError(f"duplicate or out of bounds {p}")
                if cells[y-CAMP[1], z-CAMP[2], x-CAMP[0]] != index:
                    raise ValueError(f"unexpected original state {p}")
                if index:
                    if state(palette[index]) != state(name):
                        raise ValueError(f"anchor changed {p}")
                    anchors[p] = name
                else:
                    if state(name)[0] not in {"stone_bricks", "cobblestone", "oak_planks", "stripped_oak_log",
                                              "stripped_jungle_log", "stripped_oak_wood", "oak_slab", "oak_stairs"}:
                        raise ValueError(f"unexpected repair material {p}")
                    patch[p] = name
    # Independent allowed footprint. Nothing at foot or head height in the north
    # gallery. On the south side only the sill, two post sockets and the open cut.
    north = {(x, 75, -792) for x in range(-796, -783)}
    south = {(-795, 71, -752), (-791, 71, -752)}
    south |= {(x, y, -752) for x in range(-790, -781) for y in range(68, 72)}
    south |= {(x, y, -752) for x in range(-781, -777) for y in range(65, 72)}
    if patch.keys() != north | south or len(anchors) != 31:
        raise ValueError("unexpected footprint")
    if {(x//16, z//16) for x, y, z in anchors | patch} != CHUNKS:
        raise ValueError("changed required chunk set")
    return anchors, patch


def saved(folder, status, anchors, patch):
    w = World(folder)
    for cx, cz in CHUNKS:
        doc = nbtlib.File.parse(io.BytesIO(zlib.decompress(w.raw(cx, cz))))
        if str(doc.get("ChunkBukkitValues", {}).get("qidengguild:atlas")) != MAP:
            raise ValueError(f"missing district stamp at {cx} {cz}")
    for p, name in (anchors | patch).items():
        want = "air" if status == "before" and p in patch else name
        got = w.block(*p)
        if state(want) != state(got):
            raise ValueError(f"{status} {p} expected {want}, got {got}")
    print(f"PASS stopped test copy {status}, 5 installed chunks, 31 anchors and 79 edge cells")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("atlas", type=Path)
    parser.add_argument("--before", type=Path, help="Unmodified test overworld folder")
    parser.add_argument("--after", type=Path, help="Repaired test overworld folder")
    args = parser.parse_args()
    anchors, patch = plan(args.atlas)
    print("PASS original AIR only, north soffit 13, south supports 66, exact bounds and anchors")
    for status in ("before", "after"):
        if folder := getattr(args, status):
            saved(folder, status, anchors, patch)
