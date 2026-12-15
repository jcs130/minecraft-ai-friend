"""Voxel scene primitives. All local heights use a player's feet (floor is y=-1)."""

import json
from collections import Counter
from copy import deepcopy
from functools import lru_cache
from itertools import product
from pathlib import Path

from .anvil import AIR, require

CARDINAL = ((1, 0), (0, 1), (-1, 0), (0, -1))
SPOKES = ((-1, -1), (-1, 1), (1, -1), (1, 1))
HAZARD = {
    "cactus",
    "magma_block",
    "campfire",
    "soul_campfire",
    "fire",
    "soul_fire",
    "powder_snow",
    "pointed_dripstone",
    "lava",
    "wither_rose",
    "sweet_berry_bush",
    "cobweb",
    "water",
}
RECESSED = {
    "rail",
    "powered_rail",
    "activator_rail",
    "detector_rail",
    "redstone_wire",
    "torch",
    "soul_torch",
    "short_grass",
    "fern",
}
PLACED_FLUID = {
    "water",
    "lava",
    "bubble_column",
    "seagrass",
    "kelp",
    "kelp_plant",
    "tall_seagrass",
}
NO_MOTION = {
    "light",
    "structure_void",
    "sculk_vein",
    "snow",
    "ladder",
    "glow_lichen",
    "vine",
    "tripwire",
    "tripwire_hook",
    "flower_pot",
    "string",
    "cobweb",
    "bamboo",
    "bamboo_sapling",
    "sugar_cane",
    "lily_pad",
    "repeater",
    "comparator",
    "brewing_stand",
    "hanging_roots",
    "pink_petals",
    "sweet_berry_bush",
    "cave_vines",
    "cave_vines_plant",
    "weeping_vines",
    "weeping_vines_plant",
    "twisting_vines",
    "twisting_vines_plant",
}
# External inventory/command/POI data is never created or inferred from a block.
UNSAFE_WRITE = {
    "barrier",
    "spawner",
    "bedrock",
    "light",
    "end_portal",
    "nether_portal",
    "end_gateway",
    "lava",
    "fire",
    "soul_fire",
    "mob_spawner",
    "jigsaw",
    "structure_block",
    "structure_void",
    "command_block",
    "chest",
    "trapped_chest",
    "barrel",
    "beacon",
    "dispenser",
    "dropper",
    "hopper",
    "furnace",
    "lectern",
    "end_portal_frame",
    "gateway",
    "decorated_pot",
    "bell",
    "campfire",
    "soul_campfire",
    "sculk_sensor",
    "enchanting_table",
    "chiseled_bookshelf",
    "crafter",
    "jukebox",
    "suspicious_sand",
    "suspicious_gravel",
    "tnt",
    "piston",
    "moving_piston",
    "sticky_piston",
    "end_rod_marker",
    "respawn_anchor",
    "anvil",
    "brewing_stand",
    "composter",
    "loom",
    "stonecutter",
    "grindstone",
    "smithing_table",
    "cartography_table",
    "fletching_table",
    "blast_furnace",
    "smoker",
    "cauldron",
    "lodestone",
    "beehive",
    "bee_nest",
    "conduit",
    "ender_chest",
    "cave_air",
    "void_air",
    "vault",
    "trial_spawner",
}
UNSAFE_SUFFIX = (
    "_bed",
    "_sign",
    "_head",
    "_skull",
    "_banner",
    "_command_block",
    "_shulker_box",
    "_door",
)


def span(start, end):
    return range(min(start, end), max(start, end) + 1)


def salt(x, y, z, mod):
    h = (x * 374761393 + y * 668265263 + z * 196613 + 137) & 0xFFFFFFFF
    return (((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF) % mod


def box_bounds(keys):
    x, y, z = zip(*keys)
    return min(x), min(y), min(z), max(x), max(y), max(z)


def includes(box, p):
    x, y, z = p
    return box[0] <= x <= box[3] and box[1] <= y <= box[4] and box[2] <= z <= box[5]


class Blocks:
    def __init__(self, path):
        data = json.loads(Path(path).read_text("utf8"))
        require(
            data["protocol"] == 767 and len(data["blocks"]) > 1000,
            "1.21.1 block catalog",
        )
        self.data = data["blocks"]
        self.state = lru_cache(maxsize=1024)(self.state)
        self.motion = lru_cache(maxsize=4096)(self.motion)

    def state(self, description):
        name, _, args = description.partition(":")
        require(
            name in self.data
            and name not in UNSAFE_WRITE
            and not name.endswith(UNSAFE_SUFFIX),
            "invalid blueprint block " + description,
        )
        definition = self.data[name]
        props = dict(definition["defaults"])
        for assignment in args.split(",") if args else ():
            k, v = assignment.split("=")
            require(
                k in props and v in definition["values"][k],
                "invalid block state " + description,
            )
            props[k] = v
        return name, tuple(sorted(props.items()))

    def solid(self, name):
        return self.data.get(name, {}).get("full", False) and name not in HAZARD

    def motion(self, state):
        name, props = state
        if name in AIR:
            return False
        if name in PLACED_FLUID or ("waterlogged", "true") in props:
            return True
        if (
            name in NO_MOTION
            or name in RECESSED
            or name.endswith(
                (
                    "_sign",
                    "_torch",
                    "_button",
                    "_pressure_plate",
                    "_carpet",
                    "_banner",
                    "_sapling",
                    "_flower",
                    "_coral_fan",
                )
            )
        ):
            return False
        return self.data.get(name, {}).get("collides", True)


class Scene:
    def __init__(self, source, blocks, key):
        self.source = source
        self.blocks = blocks
        self.id = key
        self.site = deepcopy(source.sites[key])
        self.world = self.site["world"]
        self.rooms = self.site["rooms"]
        self.palette = {}
        self.cells = {}
        self.anchors = {}
        self.spares = []
        self.paths = []
        self.marks = []
        self.triggers = []
        self.signatures = []
        self.protection = []
        self.held = Counter()
        self.retain = {}
        self.hold_columns = set()
        self.no_replace = set()

    def at(self, x, y, z):
        return self.cells.get((x, y, z)) or self.source.at(self.world, x, y, z)

    def old(self, x, y, z):
        return self.source.block(self.world, x, y, z)

    def name(self, x, y, z):
        return self.at(x, y, z)[0]

    def put(self, x, y, z, material):
        if isinstance(material, tuple):
            material = material[salt(x, y, z, len(material))]
        self.cells[x, y, z] = self.blocks.state(material)

    def local(self, center, turn=0):
        return Frame(self, *center, turn % 4)

    def room(self, index, turn=0):
        return self.local(self.rooms[index]["center"], turn)

    def story(self, index, title, line, formation=None):
        room = self.rooms[index]
        room["name"] = title
        room["hint"] = line
        if formation:
            room["formation"] = formation

    def anchor(self, name, point):
        require(name not in self.anchors, "duplicate survey mark " + name)
        self.anchors[name] = point
        return point

    def pin(self, name, point, surface):
        x, y, z = point
        self.put(x, y - 1, z, surface)
        self.signatures.append((name, point, surface))
        self.anchor(name, point)
        return point

    def protect(self, *box):
        require(
            len(box) == 6 and all(a <= b for a, b in zip(box[:3], box[3:])),
            "invalid structure bounds",
        )
        self.protection.append(list(box))

    def entry(self):
        return tuple(self.site.get("entry") or self.rooms[0]["center"])

    def path(self, label, *marks):
        """The verifier must actually find each path in the final, filtered blocks."""
        self.paths.append([label, list(marks)])

    def standing(self, x, y, z, height=2):
        return self.blocks.solid(self.name(x, y - 1, z)) and all(
            self.name(x, y + dy, z) in AIR | RECESSED for dy in range(height)
        )


class Frame:
    def __init__(self, a, x, y, z, turn=0):
        self.a = a
        self.x = x
        self.y = y
        self.z = z
        self.u = CARDINAL[turn % 4]
        self.v = CARDINAL[(turn + 1) % 4]
        self.turn = turn % 4

    def pos(self, x=0, y=0, z=0):
        return (
            self.x + x * self.u[0] + z * self.v[0],
            self.y + y,
            self.z + x * self.u[1] + z * self.v[1],
        )

    def loc(self, x=0, y=0, z=0, turn=0):
        return Frame(self.a, *self.pos(x, y, z), self.turn + turn)

    def set(self, x, y, z, m):
        self.a.put(*self.pos(x, y, z), m)

    def name(self, x, y, z):
        return self.a.name(*self.pos(x, y, z))

    def fill(self, x, y, z, u, v, w, m):
        for i, j, k in product(span(x, u), span(y, v), span(z, w)):
            self.set(i, j, k, m)

    def post(self, x, y, z, end, m):
        for j in span(y, end):
            self.set(x, j, z, m)

    def arch(self, x, y, z, rise, width, support, top, cap=None):
        """Profile of a transverse stone arch with optional contrasting keystone."""
        for i in range(-width, width + 1):
            d = width - abs(i)
            h = rise - max(0, min(rise - 3, 3 - d))
            if d == 0:
                self.post(x + i, y, z, y + h, support)
            elif h < rise:
                self.post(x + i, y + h, z, y + rise, top)
            else:
                self.set(x + i, y + rise, z, top)
        if cap:
            self.set(x, y + rise, z, cap)

    def wreath(self, x, y, z, radius, m, inner=None):
        low = (radius - 1 if inner is None else inner) ** 2
        for i, j in product(span(-radius, radius), repeat=2):
            if low < i * i + j * j <= (radius + 0.4) ** 2:
                self.set(x + i, y, z + j, m)

    def light(self, x, y, z, length=0, block="lantern"):
        if length:
            self.post(x, y + 1, z, y + length, "chain")
        self.set(
            x,
            y,
            z,
            block + ":hanging=true"
            if block in ("lantern", "soul_lantern") and length
            else block,
        )

    def clear(self, x, y, z, h=3):
        self.post(x, y, z, y + h - 1, "air")

    def platform(self, x, y, z, x2, z2, mat, clear=3):
        self.fill(x, y - 1, z, x2, y - 1, z2, mat)
        if clear:
            self.fill(x, y, z, x2, y + clear - 1, z2, "air")

    def mark(self, key, x=0, y=0, z=0):
        return self.a.anchor(key, self.pos(x, y, z))

    def pin(self, key, x, y, z, surface):
        return self.a.pin(key, self.pos(x, y, z), surface)

    def footing(self, x, y, z, mat, limit=12):
        for t in range(limit):
            if self.a.blocks.solid(self.name(x, y - t, z)):
                return
            self.set(x, y - t, z, mat)
        require(
            self.a.blocks.solid(self.name(x, y - limit, z)),
            f"unanchored support {self.pos(x, y, z)}",
        )
