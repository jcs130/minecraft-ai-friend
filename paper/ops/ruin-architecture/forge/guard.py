"""Deny changes to recorded footprints, anchors, live objects and unknown chunks.

Both block history and the complete terrain must be obtained from the SAME stopped
server. No world folder, player data, POI, entity region or database is edited.
"""

import io
import math
import re
import zlib
from collections import Counter, defaultdict
from functools import lru_cache

import nbtlib
import yaml

from .anvil import AIR, BOUNDS, region_key, require, slot
from .model import UNSAFE_SUFFIX, UNSAFE_WRITE, box_bounds, includes, span

PUBLIC = re.compile(
    r"qd_block_access_(?:editors|outside_\d+)|qd_aincrad_(?:map|outside_[ns][ew])"
)
# These two already surround the designated assembly button. Never a housing area.
LANDINGS = {
    "aincrad_01": "qd_aincrad01_landing",
    "sky_watch": "qd_ain_skyvillage_landing",
}
ATTACHED = (
    "_button",
    "_pressure_plate",
    "_rail",
    "_wall_torch",
    "_ladder",
    "_tripwire_hook",
)
ENTITIES = (
    "item_frame",
    "glow_item_frame",
    "painting",
    "armor_stand",
    "block_display",
    "item_display",
    "text_display",
    "leash_knot",
    "interaction",
    "item",
    "marker",
    "minecart",
    "boat",
    "villager",
    "allay",
    "wolf",
    "cat",
    "parrot",
    "horse",
    "donkey",
    "mule",
    "camel",
    "llama",
    "fox",
    "turtle",
    "axolotl",
)
RESERVED = {
    "ladder",
    "tripwire",
    "tripwire_hook",
    "repeater",
    "comparator",
    "rail",
    "lever",
    "redstone_wire",
    "redstone_torch",
    "redstone_wall_torch",
    "daylight_detector",
    "spawner",
    "end_portal_frame",
    "powder_snow_cauldron",
    "water_cauldron",
    "lava_cauldron",
    "respawn_anchor",
}
ABOVE_OR_SIDE = (
    (0, 0, 0),
    (0, 1, 0),
    (0, -1, 0),
    (0, 0, 1),
    (0, 0, -1),
    (1, 0, 0),
    (-1, 0, 0),
)


def grow(q, pad=1):
    return q[0] - pad, q[1] - pad, q[2] - pad, q[3] + pad, q[4] + pad, q[5] + pad


def intersects(a, b):
    return all(x <= v and y >= u for x, y, u, v in zip(a[:3], a[3:], b[:3], b[3:]))


@lru_cache(maxsize=4)
def regions(path):
    return yaml.safe_load(path.read_text("utf8"))["regions"]


def region_denials(scene, bounds):
    root = scene.source.root / "plugins/WorldGuard/worlds" / scene.world
    rules = regions(root / "regions.yml")
    rejects = []
    for name, reg in rules.items():
        if name == "__global__":
            continue
        if "min" in reg and "max" in reg:
            box = tuple(
                int(reg[edge][axis]) for edge in ("min", "max") for axis in "xyz"
            )
        elif "points" in reg:
            coords = [(i["x"], i["z"]) for i in reg["points"]]
            xs, zs = zip(*coords)
            box = (min(xs), reg["min-y"], min(zs), max(xs), reg["max-y"], max(zs))
        else:
            raise ValueError("unsupported protected region geometry")
        if not intersects(bounds, box):
            continue
        if not any(reg.get("owners", {}).values()) and (
            PUBLIC.fullmatch(name) or name == LANDINGS.get(scene.id)
        ):
            continue
        rejects.append(box)
    return rejects


def entity_points(root, w, box):
    """Read the separate entity stream. Skip transient monsters but guard displays and assets."""
    a, _b, c, x, _y, z = box
    keys = defaultdict(list)
    for cx in span(a // 16, x // 16):
        for cz in span(c // 16, z // 16):
            keys[region_key(cx, cz)].append((cx, cz))
    require((root / w / "entities").is_dir(), "missing entity storage")
    for reg, coords in keys.items():
        path = root / w / "entities" / reg
        if not path.is_file():
            continue
        blob = path.read_bytes()
        for cx, cz in coords:
            i = slot(cx, cz)
            offset = int.from_bytes(blob[i : i + 4], "big")
            if not offset:
                continue
            start = (offset >> 8) * 4096
            size = int.from_bytes(blob[start : start + 4], "big")
            require(
                start >= 8192
                and 1 < size <= 4096 * (offset & 255) - 4
                and blob[start + 4] == 2,
                "unknown entity storage",
            )
            data = nbtlib.File.parse(
                io.BytesIO(zlib.decompress(blob[start + 5 : start + size + 4]))
            )
            require(tuple(map(int, data["Position"])) == (cx, cz), "wrong entity chunk")
            for entity in data["Entities"]:
                key = str(entity.get("id", "?"))
                if (
                    not key.startswith("minecraft:")
                    or key.endswith(ENTITIES)
                    or entity.get("Tags")
                    or any(
                        k in entity
                        for k in (
                            "Owner",
                            "CustomName",
                            "Tame",
                            "Passengers",
                            "BukkitValues",
                            "Leash",
                        )
                    )
                ):
                    yield tuple(math.floor(v) for v in entity["Pos"])


def fixture(m):
    return m not in AIR and (
        m in RESERVED
        or m in UNSAFE_WRITE
        or m.endswith(UNSAFE_SUFFIX + ATTACHED)
        or m.startswith(("potted_", "infested_"))
        or ":" in m
    )


def room_box(scene):
    x, y, z = zip(*(room["center"] for room in scene.rooms))
    return min(x) - 24, min(y) - 8, min(z) - 24, max(x) + 24, max(y) + 12, max(z) + 24


def filter_scene(scene):
    """Filter before path testing. A conflict at an essential tile fails subsequent certification."""
    world = scene.world
    source = scene.source
    require(world == source.sites[scene.id]["world"], "moved world")
    require(
        scene.site.get("reward") == source.sites[scene.id].get("reward"), "reward drift"
    )
    require(scene.entry() == tuple(source.sites[scene.id]["entry"]), "entry drift")
    require(len(scene.cells) < 2_000_000, "oversized blueprint")
    bounds = grow(box_bounds(scene.cells or [scene.entry()]), 3)
    require(
        bounds[4] < 323
        and bounds[1] >= -67
        and bounds[3] - bounds[0] <= 220
        and bounds[5] - bounds[2] <= 220,
        "outside envelope",
    )
    safe = [room_box(scene), *scene.site.get("protection-boxes", ()), *scene.protection]
    station = scene.site.get("approach", {}).get("station", {}).get("bounds")
    if station:
        safe.append(station)
    denied = region_denials(scene, bounds)
    prior = source.prior(world, bounds)
    holds = {p: "history" for p in prior}

    def reserve(p, label):
        for dx, dy, dz in ABOVE_OR_SIDE:
            holds.setdefault((p[0] + dx, p[1] + dy, p[2] + dz), label)

    for p in prior:
        reserve(p, "history_support")
    for p in entity_points(source.root, world, bounds):
        if includes(bounds, p):
            reserve(p, "entity")
            reserve((p[0], p[1] + 1, p[2]), "entity")
    cols = defaultdict(list)
    for p in scene.cells:
        x, y, z = p
        require(
            BOUNDS[0] <= y <= BOUNDS[1] and any(includes(box, p) for box in safe),
            f"{scene.id}: unprotected edit {p}",
        )
        cols[(x // 16, z // 16)].append(p)
    import numpy as np

    for cx in span(bounds[0] // 16, bounds[3] // 16):
        for cz in span(bounds[2] // 16, bounds[5] // 16):
            col = source.column(world, cx, cz)
            if not col or not col.full:
                require(
                    (cx, cz) not in cols,
                    f"{scene.id}: incomplete pre-existing chunk {cx},{cz}",
                )
                continue
            for p in col.objects:
                reserve(p, "block_entity")
            for p in col.ticks:
                reserve(p, "scheduled_tick")
            for sy, (states, idx) in col.data.items():
                if not bounds[1] // 16 <= sy <= bounds[4] // 16:
                    continue
                for j, (m, props) in enumerate(states):
                    if not fixture(m):
                        continue
                    for y, z, x in np.argwhere(idx == j):
                        p = (cx * 16 + int(x), sy * 16 + int(y), cz * 16 + int(z))
                        if includes(bounds, p):
                            reserve(p, "fixture")
    count = Counter()
    for chunk, positions in cols.items():
        col = source.column(world, *chunk)
        for p in positions:
            old = col.at(*p)
            target = scene.cells[p]
            require(old[0] != "missing", f"missing section {p}")
            if old == target or old[0] in AIR and target[0] in AIR:
                del scene.cells[p]
                continue
            reason = holds.get(p)
            if not reason and any(includes(zone, p) for zone in denied):
                reason = "region"
            if p in scene.no_replace:
                reason = "preserved"
            if reason:
                count[reason] += 1
                scene.retain[p] = (reason, old[0], target[0])
                del scene.cells[p]
                continue
            require(not fixture(old[0]), "unguarded special block")
            require(
                p not in prior and p not in col.fixed, "history or block object altered"
            )
    if scene.id == "sunken_dynasty":
        # A live fish, boat or dropped object retains its own unedited water pocket.
        # Glaze only already-approved cuts, never the protected cell or new territory.
        for (x, y, z), (reason, before, after) in list(scene.retain.items()):
            if (
                before
                not in ("water", "seagrass", "tall_seagrass", "kelp", "kelp_plant")
                or y >= 62
            ):
                continue
            for dx, dy, dz in ABOVE_OR_SIDE:
                p = x + dx, y + dy, z + dz
                if p in scene.cells and scene.cells[p][0] in AIR:
                    scene.cells[p] = scene.blocks.state("cyan_stained_glass")
                    count["water_glazing"] += 1
    scene.held = count
    for p in scene.cells:
        require(p not in holds, "frozen block changed")
    for box in scene.protection:
        if box not in scene.site.setdefault("protection-boxes", []):
            scene.site["protection-boxes"].append(box)
    return count
