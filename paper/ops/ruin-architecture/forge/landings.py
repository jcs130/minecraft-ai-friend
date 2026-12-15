"""Two new trailheads. Existing stations, signs, inventories and IDs stay in place."""

import json
from dataclasses import dataclass
from itertools import product

import nbtlib as nbt

from .anvil import AIR, require
from .model import span
from .routes import LAMP, OCHRE, TARNISH, WOOD


@dataclass(frozen=True)
class Terminal:
    world: str
    name: str
    landing: tuple
    marker: tuple
    key: tuple
    bounds: tuple
    rotation: int
    hint: str
    lines: tuple

    def yaml(self):
        return {
            "entry": list(self.landing),
            "hint": self.hint,
            "station": {
                "name": self.name,
                "board": list(self.marker),
                "button": list(self.key),
                "bounds": list(self.bounds),
            },
        }

    def tile(self):
        return "spruce_sign", (
            ("rotation", str(self.rotation)),
            ("waterlogged", "false"),
        )

    def record(self):
        # Strictly plain text. Both sides remain readable on the physical way back.
        def side():
            messages = nbt.List[nbt.String](
                [
                    nbt.String(
                        json.dumps(
                            {"text": line}, ensure_ascii=False, separators=(",", ":")
                        )
                    )
                    for line in self.lines
                ]
            )
            return nbt.Compound(
                {
                    "messages": messages,
                    "color": nbt.String("yellow"),
                    "has_glowing_text": nbt.Byte(1),
                }
            )

        return nbt.Compound(
            {
                "id": nbt.String("minecraft:sign"),
                **{k: nbt.Int(v) for k, v in zip("xyz", self.marker)},
                "is_waxed": nbt.Byte(1),
                "keepPacked": nbt.Byte(0),
                "front_text": side(),
                "back_text": side(),
            }
        )


TERMINALS = {
    "illager_camp": Terminal(
        "world",
        "黑旗·林北猎棚",
        (-1637, 63, -2583),
        (-1638, 63, -2581),
        (-1637, 63, -2581),
        (-1639, 62, -2585, -1635, 70, -2581),
        8,
        "在猎棚木台集合，按南面橙灯上的石钮到林缘。进营后用西侧低一格的石钮选难度。通关 30 秒后回到猎棚。",
        ("黑旗林营", "猎棚木台集合", "橙灯石钮入林", "通关三十秒回程"),
    ),
    "sunken_dynasty": Terminal(
        "aincrad",
        "王陵·候潮渡",
        (-259, 64, 410),
        (-257, 64, 408),
        (-259, 64, 408),
        (-263, 63, 406, -255, 70, 414),
        0,
        "候潮渡木栈桥集合，按北面蓝灯上的石钮至镜湖祭台。西北石钮选挑战，进场后投票，东门护送，北门封印。通关 30 秒后回渡口。",
        ("失落王朝陵墓", "蓝灯石钮渡湖", "选难度后投票", "东护送 北封印"),
    ),
}


def boards(world, edits):
    """Accept new block entities only at the two named, surveyed landing coordinates."""
    result = {}
    for term in TERMINALS.values():
        if world != term.world or term.marker not in edits:
            continue
        require(edits[term.marker] == term.tile(), "incorrect station board state")
        result[term.marker] = term.record()
    for loc, (name, _) in edits.items():
        if name.endswith("_sign"):
            require(loc in result, "unapproved sign")
    return result


def shelter(a, t):
    """A black and amber forester's lean-to beyond the inhabited area."""
    f = a.local(t.landing)
    for x, z in product(span(-2, 2), repeat=2):
        require(
            f.name(x, -1, z) in ("grass_block", "dirt", "stone"),
            "not natural soil at woodland shelter",
        )
        require(
            f.name(x, 0, z) in AIR | {"fern", "short_grass"}, "not a natural clearing"
        )
        f.set(x, -1, z, "dark_oak_planks" if abs(x) == 2 else WOOD)
        if f.name(x, 0, z) not in AIR:
            f.set(x, 0, z, "air")
    for x in (-2, 2):
        for z in (-2, 2):
            f.post(x, -1, z, 3, "stripped_dark_oak_log")
            f.set(x, 4, z, "dark_oak_slab")
        f.fill(x, 3, -1, x, 3, 1, "dark_oak_log:axis=z")
        f.light(x, 2, 0, 1)
    for x in span(-1, 1):
        for z in span(-2, 2):
            f.set(
                x,
                4 if x else 5,
                z,
                "orange_terracotta" if z in (-2, 2) else "black_terracotta",
            )
        f.set(x, 3, 2, "dark_oak_log:axis=x")
    f.post(2, 4, 2, 7, "dark_oak_fence")
    f.fill(0, 6, 2, 1, 7, 2, "black_terracotta")
    f.set(1, 6, 2, "ochre_froglight")
    f.set(0, -1, 2, OCHRE)
    a.path("穿过猎棚", f.pos(0, 0, -3), f.pos(), f.pos(0, 0, 1))
    a.path("林北步道", f.pos(), a.entry())


def ferry(a, t):
    """A moored cedar barge beyond the encounter with a walkable route to the dais."""
    f = a.local(t.landing)
    # Two submerged runners, bow and stern hung over the water, amber gunwales.
    for z in span(-7, 7):
        width = min(4, 8 - abs(z))
        for x in span(-width, width):
            f.set(x, -2, z, "dark_oak_planks")
            f.set(x, -1, z, "stripped_dark_oak_log:axis=z" if abs(x) == width else WOOD)
            if abs(x) == width and abs(z) <= 4 and z not in (0, 1):
                f.set(x, 0, z, TARNISH)
        if z in (-5, -3, 3, 5):
            for s in (-1, 1):
                x = s * width
                f.post(x, -2, z, 0, "stripped_mangrove_log")
                f.light(x, 1, z)
    # Asymmetric lateen sail, visible from both branches and the pier.
    f.post(-3, -1, 0, 10, "stripped_spruce_log")
    f.fill(-3, 9, -3, -3, 9, 4, "spruce_log:axis=z")
    for z in span(-3, 4):
        for y in span(8 - abs(z), 8):
            x = -3 if y >= 7 else -4
            if z:
                f.set(x, y, z, "white_terracotta" if y != 7 else "blue_terracotta")
    f.set(-3, 10, 0, OCHRE)
    f.set(0, -1, -2, LAMP)
    f.set(1, -1, -2, "cyan_terracotta")
    # A broad open spine. Leave both existing water exits on the south bank clear.
    first = a.room(0)
    for z in span(9, 18):
        for x in span(-1, 1):
            first.set(x, -1, z, "stripped_spruce_log:axis=z")
            first.set(
                x,
                0,
                z,
                "spruce_stairs:facing=south"
                if z == 10
                else "spruce_planks"
                if z > 10
                else "air",
            )
        if z in (11, 15):
            for x in (-2, 2):
                first.post(x, -3, z, 1, "dark_oak_log")
                first.light(x, 2, z)
    a.protect(-263, 59, 395, -255, 75, 417)
    a.path(
        "湖面渡桥",
        f.pos(),
        f.pos(-1, 0, -2),
        first.pos(0, 1, 12),
        first.pos(0, 0, 8),
        first.pos(),
    )
    a.path("登船", f.pos(0, 0, 6), f.pos())


def build(a):
    t = TERMINALS.get(a.id)
    if not t:
        return
    require(
        a.world == t.world and "approach" not in a.site, "unexpected existing platform"
    )
    a.site["approach"] = t.yaml()
    a.protect(*t.bounds)
    if a.id == "illager_camp":
        shelter(a, t)
    else:
        ferry(a, t)
    require(a.old(*t.marker) in AIR | {"short_grass", "fern"}, "occupied board")
    a.cells[t.marker] = t.tile()
    a.put(*t.key, "stone_button:face=floor,facing=north,powered=false")


def verify(a):
    t = TERMINALS.get(a.id)
    if not t:
        return
    require(
        a.site["approach"] == t.yaml() and list(t.bounds) in a.site["protection-boxes"],
        "station footprint drift",
    )
    require(
        a.cells.get(t.marker) == t.tile()
        and a.cells.get(t.key)
        == a.blocks.state("stone_button:face=floor,facing=north,powered=false"),
        "station fixtures lost",
    )
    require(a.standing(*t.landing, height=3), "unsafe station landing")
    for x, y, z in (t.key, t.marker):
        require(
            a.blocks.solid(a.name(x, y - 1, z)) and a.name(x, y + 1, z) in AIR,
            "station furniture obstructed",
        )
    if a.id == "illager_camp":
        require(not a.retain, "natural clearing no longer free")
