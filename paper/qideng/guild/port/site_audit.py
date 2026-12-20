"""Read QDG2 plus a stopped lab copy. Inspect geometry only, never change the world."""
import argparse
from collections import Counter
import io
import json
from pathlib import Path
import zlib

import nbtlib
import numpy as np

from audit import CATALOG, Walk
from preflight import read
from survey import World


SKIP = 65535
LAMP = {
    "undead_crypt": "pearlescent_froglight", "creeping_crypt": "verdant_froglight",
    "bunker": "ochre_froglight", "aincrad_01": "ochre_froglight",
    "corsair_cove": "ochre_froglight", "deep_mineworks": "ochre_froglight",
    "ember_foundry": "shroomlight", "frost_keep": "sea_lantern",
    "jungle_covenant": "verdant_froglight", "sky_watch": "sea_lantern",
    "sunken_dynasty": "sea_lantern", "tide_sanctum": "sea_lantern",
    "void_citadel": "sea_lantern", "winter_manor": "ochre_froglight",
}


def inside(box, pos):
    return all(lo <= v <= hi for lo, v, hi in zip(box[:3], pos, box[3:]))


def kind(state):
    return state.split("[", 1)[0]


def coordinates(lo, mask):
    for y, z, x in zip(*np.nonzero(mask)):
        yield (int(x)+lo[0], int(y)+lo[1], int(z)+lo[2]), (y, z, x)


def chunks_match(world, digest, zones):
    chunks = {(cx, cz) for _, (x, _, z, xx, _, zz), _ in zones
              for cx in range(x//16, xx//16+1) for cz in range(z//16, zz//16+1)}
    for cx, cz in sorted(chunks):
        raw = world.raw(cx, cz)
        if raw is None:
            raise ValueError(f"missing chunk {cx} {cz}")
        chunk = nbtlib.File.parse(io.BytesIO(zlib.decompress(raw)))
        if (int(chunk["xPos"]), int(chunk["zPos"])) != (cx, cz) or str(
                chunk.get("ChunkBukkitValues", {}).get("qidengguild:atlas")) != digest:
            raise ValueError(f"atlas stamp mismatch {cx} {cz}")
    return len(chunks)


def role(name, box, sites):
    if name == "guild":
        return "hall"
    if inside(box, sites[name]["gate"]):
        return "platform" if name == "trial" else "gate"
    if name == "trial" and inside(box, (-49, 75, -27)):
        return "stairs"
    return "room"


def overlaps(zones, palette, sites, world, walk):
    """Pairwise written cells, not horizontal outlines. Atlas.Installer.plan uses the later non-SKIP."""
    counts = Counter(foreignSites=0, gatePairs=0)
    changes, cells = [], []
    for j, (name, box, later) in enumerate(zones):
        for i, (prior, other, earlier) in enumerate(zones[:j]):
            lo = list(map(max, box[:3], other[:3]))
            hi = list(map(min, box[3:], other[3:]))
            if any(a > b for a, b in zip(lo, hi)):
                continue
            counts["boxPairs"] += 1
            def crop(bounds, data):
                x, y, z = np.subtract(lo, bounds[:3])
                X, Y, Z = np.subtract(hi, bounds[:3])+1
                return data[y:Y, z:Z, x:X]
            a, b = crop(other, earlier), crop(box, later)
            both = (a != SKIP) & (b != SKIP)
            if not both.any():
                continue
            counts["writtenPairs"] += 1
            if prior != name and "guild" not in (prior, name):
                counts["foreignSites"] += 1
            roles = [role(prior, other, sites), role(name, box, sites)]
            if "gate" in roles:
                counts["gatePairs"] += 1
            diff = both & (a != b)
            if not diff.any():
                continue
            transitions = Counter()
            matches = 0
            positions = []
            for pos, index in coordinates(lo, diff):
                old, new = palette[a[index]], palette[b[index]]
                current = world.block(*pos)
                matches += int(kind(new) == kind(current))
                transitions[kind(old)+"->"+kind(new)] += 1
                positions.append(pos)
                if name != "void_citadel" or roles != ["room", "gate"] or new != "air":
                    continue
                x, y, z = pos
                foot = sites[name]["gate"][1]
                # No floating fragment or block in a marked head/foot cell is a safe standalone repair.
                if current != "air":
                    reason = "changed-on-disk"
                elif walk.kind(x, foot, z).endswith("_fence"):
                    reason = "fence" if y == foot+1 else "unsupported-over-fence"
                elif walk.safe(x, foot, z):
                    reason = {0: "feet", 1: "head", 2: "jump"}.get(y-foot, "unsupported-over-walkway")
                else:
                    reason = "manual-review"
                cells.append(dict(xyz=pos, original=old, saved=current, reason=reason))
            changed_box = [min(v) for v in zip(*positions)] + [max(v) for v in zip(*positions)]
            changes.append(dict(ids=[i, j], sites=[prior, name], roles=roles, bounds=lo+hi,
                                changedBounds=changed_box, both=int(both.sum()), different=len(positions),
                                savedKindMatches=matches, transitions=transitions))
    return counts, changes, dict(cells=cells, reasons=Counter(c["reason"] for c in cells), restore=[])


def neighbors(walk, pos):
    """Direct neighbors of the floor key and its support, excluding both blocks themselves."""
    x, y, z = pos
    for layer in (y, y-1):
        for dx, dz in [(1, 0), (-1, 0), (0, 1), (0, -1)]:
            yield walk.kind(x+dx, layer, z+dz)
    yield walk.kind(x, y+1, z)
    yield walk.kind(x, y-2, z)


def keys(site):
    """Return original authored controls (role, button, support, walk origin)."""
    gate = site["gate"]
    x, y, z = site["button"]
    if site["id"] == "trial":
        for i, base in enumerate(("lime_concrete", "orange_concrete", "purple_concrete")):
            yield (x, y, z+3*i), ("entry", "stone_button", base, gate)
        for room in site["rooms"]:
            x, y, z = room["center"]
            d = room["radius"]
            yield (x+d-3, y, z-d+3), ("next", "stone_button", "emerald_block", room["center"])
            yield (x-d+5, y, z-d+3), ("exit", "oak_button", "redstone_block", room["center"])
    else:
        yield (x, y, z), ("entry", "stone_button", "chiseled_stone_bricks", gate)
        if site["id"] in LAMP:
            room = site["rooms"][0]["center"]
            x, y, z = room
            pos = (x-4, y, z-2) if site["id"] == "sunken_dynasty" else (x, y, z+2)
            yield pos, ("first-room", "stone_button", LAMP[site["id"]], room)


def fixtures(site, zones, palette, world):
    """Read the real blocks, including skipped cells. Deduplicate room/corridor intersections."""
    points, planned = {}, {}
    for name, box, data in zones:
        if name != site["id"]:
            continue
        # A later region can also erase a button.
        for pos in tuple(planned):
            if inside(box, pos):
                x, y, z = np.subtract(pos, box[:3])
                if data[y, z, x] != SKIP:
                    del planned[pos]
        indices = [i for i, v in enumerate(palette) if kind(v).endswith("_button")]
        for pos, idx in coordinates(box, np.isin(data, indices)):
            planned[pos] = kind(palette[data[idx]])
        saved = world.box(box)
        indices = [i for i, v in enumerate(world.palette) if kind(v).endswith(("_button", "_sign", "chest", "barrel"))]
        for pos, idx in coordinates(box, np.isin(saved, indices)):
            points[pos] = world.palette[saved[idx]]
    return planned, points


def check_site(site, zones, palette, world, walk, errors):
    name, gate, rooms = site["id"], site["gate"], site["rooms"]
    def check(ok, *msg):
        if not ok:
            errors.append([name, *msg])

    def safe(pos):
        return walk.safe(*pos) and next((n for n, b, _ in zones if inside(b, pos)), None) == name

    check(safe(gate), "arrival", gate)
    candidates, passages = 0, []
    for i, room in enumerate(rooms):
        center = room["center"]
        check(safe(center), "room", i+1, center)
        for pos in room["spawns"]:
            check(safe(pos), "spawn", i+1, pos)
            candidates += 1
        capacity = max(sum(m["count"] for m in r) for r in (room["mobs"], room["elite"]))
        check(len(set(map(tuple, room["spawns"]))) >= capacity, "wave capacity", i+1)
        if i and name != "trial":
            steps = walk.route(rooms[i-1]["center"], center)
            check(steps is not None, "passage", i, i+1)
            passages.append(steps)
    expected = dict(keys(site))
    planned, points = fixtures(site, zones, palette, world)
    buttons, surroundings = [], Counter()
    actual = {pos: kind(v) for pos, v in points.items() if kind(v).endswith("_button")}
    check(planned == actual, "atlas/saved button mismatch", sorted(set(planned.items()) ^ set(actual.items())))
    for pos in expected.keys() - actual.keys():
        check(False, "missing control", pos)
    for (x, y, z), block in sorted(actual.items()):
        pos = (x, y, z)
        support = walk.kind(x, y-1, z)
        floor = "face=floor" in points[pos]
        purpose, steps = "decoration", None
        if pos in expected:
            purpose, want, below, origin = expected[pos]
            check((block, support) == (want, below) and floor and safe(pos), "button", pos, support)
            steps = walk.route(origin, pos)
            check(steps is not None, "approach", pos)
        else:
            check(name == "illager_camp" and block == "stone_button" and floor
                  and support in {"rooted_dirt", "grass_block", "coarse_dirt", "cobblestone"}, "unclassified", pos)
            surroundings.update(neighbors(walk, pos))
        buttons.append(dict(xyz=pos, kind=block, support=support, role=purpose, floor=floor, steps=steps))
    return dict(id=name, name=site["name"], gate=gate, rooms=len(rooms), spawns=candidates,
                passages=passages, firstRoomWalk=walk.route(gate, rooms[0]["center"]), buttons=buttons,
                decorationNeighbors=surroundings,
                chests=sum(kind(v)=="chest" for v in points.values()), barrels=sum(kind(v)=="barrel" for v in points.values()),
                signs=sum(kind(v).endswith("_sign") for v in points.values()))


def inspect(atlas, overworld):
    digest, palette, zones = read(atlas)
    sites = {s["id"]: s for s in json.loads(CATALOG.read_text("utf8"))["sites"]}
    if len(sites) != 16 or set(sites) != set(LAMP) | {"trial", "illager_camp"}:
        raise ValueError("review the new encounter catalogue before classifying controls")
    world = World(overworld, optional=True)
    chunks = chunks_match(world, digest, zones)
    walk = Walk(world)
    counts, changes, void = overlaps(zones, palette, sites, world, walk)
    errors = []
    rows = [check_site(s, zones, palette, world, walk, errors) for s in sites.values()]
    bridge = [walk.route((-40, 75, -12), (-48, 75, -26), 21),
              walk.route((-48, 75, -26), sites["trial"]["gate"], 21)]
    if None in bridge:
        errors.append(["guild/tower stairway"])
    critical = set()
    for s in sites.values():
        for x, y, z in [s["gate"], *dict(keys(s)), *(r["center"] for r in s["rooms"]),
                        *(p for r in s["rooms"] for p in r["spawns"])]:
            critical.update((x, y+d, z) for d in (-1, 0, 1))
    void["critical"] = [c["xyz"] for c in void["cells"] if c["xyz"] in critical]
    if void["critical"] or any(c["saved"] != "air" for c in void["cells"]):
        errors.append(["recheck changed void entrance", void["critical"]])
    if counts["foreignSites"]:
        errors.append(["different expeditions write the same blocks"])
    summary = dict(chunks=chunks, zones=len(zones), sites=len(rows), guildStairway=bridge,
                   rooms=sum(r["rooms"] for r in rows), spawns=sum(r["spawns"] for r in rows),
                   passages=sum(len(r["passages"]) for r in rows),
                   controls=Counter(b["role"] for r in rows for b in r["buttons"]), overlaps=counts,
                   floorButtons=sum(b["floor"] for r in rows for b in r["buttons"]))
    return dict(atlas=digest, summary=summary, sites=rows, changes=changes, voidAudit=void, errors=errors)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("atlas", type=Path)
    parser.add_argument("overworld", type=Path, help="offline copy with a region/ directory")
    parser.add_argument("--json", action="store_true", help="all button locations and overwritten air cells")
    parser.add_argument("--strict", action="store_true", help="also fail on room/station overlap")
    args = parser.parse_args()
    report = inspect(args.atlas, args.overworld)
    overlap = report["summary"]["overlaps"]["gatePairs"]
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(report["atlas"], json.dumps(report["summary"]))
        for site in report["sites"]:
            print(site["id"], site["gate"], site["rooms"], site["spawns"], site["passages"],
                  [(b["xyz"], b["steps"]) for b in site["buttons"] if b["role"]=="entry"],
                  Counter(b["role"] for b in site["buttons"]))
        for row in report["changes"]:
            print("OVERLAP", row["sites"], row["roles"], row["changedBounds"], row["different"], row["savedKindMatches"])
        print("VOID", report["voidAudit"]["reasons"], "restore", report["voidAudit"]["restore"])
        if overlap:
            print("REVIEW: a station overwrites part of a room. See --json for details.")
        for error in report["errors"]:
            print("FAIL", error)
    raise SystemExit(1 if report["errors"] else 2 if overlap and args.strict else 0)
