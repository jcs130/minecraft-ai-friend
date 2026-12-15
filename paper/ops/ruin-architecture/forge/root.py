"""Spore vaults hollowed between root buttresses, with an independent vent run."""

import math
from itertools import product

from .model import CARDINAL, SPOKES, salt, span
from .routes import FIRE, TARNISH, VERDANT, link

SILT = ("mud_bricks", "packed_mud", "mud_bricks", "rooted_dirt")
CAP = ("red_mushroom_block", "brown_mushroom_block", "shroomlight")
LICHEN = ("moss_block", "mossy_cobblestone", "mossy_stone_bricks", "green_terracotta")
BARK = "mangrove_wood"
STALK = "mushroom_stem"
TRACE = "lime_terracotta"


def cave(f, phase):
    for x, z in product(span(-11, 11), repeat=2):
        theta = math.atan2(z, x)
        edge = (
            math.hypot(x, z)
            + math.sin((phase + 3) * theta) * 0.8
            + math.cos(5 * theta) * 0.65
        )
        if edge > 11.7:
            continue
        high = (
            4
            + round((11 - min(11, edge)) / 5 + math.sin(theta * 2))
            + (2 if phase == 2 else 0)
        )
        y = 0
        if phase == 1 and x >= 4 and abs(z) <= 5:
            y = min(2, x - 3)
        if phase == 2 and abs(x) + abs(z) <= 3:
            y = 1
        f.post(x, -3, z, y - 1, SILT)
        f.post(x, y, z, high + 2, LICHEN)
        if edge >= 9.6:
            continue
        f.clear(x, y, z, max(4, high - y))
        if (x - z) % 5 == 0 or edge > 8:
            f.set(x, y - 1, z, LICHEN)
        if abs(x) < 2 or phase and abs(z) < 2:
            f.set(x, y - 1, z, TRACE if (x + z) % 4 else VERDANT)
        if salt(x, phase, z, 23) == 1:
            f.set(x, max(y + 4, high), z, FIRE)
    for i, j in SPOKES:
        x = i * 5
        z = j * 5
        for h in range(7):
            u = x + i * max(0, 2 - h)
            v = z + j * (h // 4)
            f.fill(u, h, v, x, h, z, BARK)
        f.set(x, 3, z - j, VERDANT)
        for k in range(5):
            f.fill(x - i * k, 5 + (k // 3), z, x - i * k, 6 + (k // 3), z + j, BARK)


def puff(f, x, y, z, colour, height):
    f.post(x, y, z, y + height - 1, STALK)
    f.set(x, y + height - 1, z, FIRE)
    for i, j in product(span(-2, 2), repeat=2):
        if abs(i) + abs(j) > 3:
            continue
        f.set(x + i, y + height - (max(abs(i), abs(j)) == 2), z + j, colour)


def design(a):
    a.site["hint"] = (
        "沿发光的菌带向南。留住蜘蛛让孢子散开。东台是通风道，往西钻过粗根进入药师温室。"
    )
    a.story(0, "赤伞菌床", "先打沼骸，留一只蜘蛛散播解药。绕到红伞背后避开袭击。")
    a.story(
        1,
        "根系风箱",
        "菌床东边有高位通风台。可绕过巨根，借横向风道接近女巫。西侧下坡通往温室。",
    )
    a.story(
        2,
        "药师的温室",
        "绿玻璃后的菌液不会漫到台上。站在干燥小岛，利用四角盘根躲开药水。",
    )
    f, g, h = [a.room(i) for i in range(3)]
    for i, r in enumerate((f, g, h)):
        cave(r, i)
    for x, z in ((-5, 1), (4, -2), (1, -6)):
        puff(f, x, 0, z, "red_mushroom_block", 4)
    # The third vault has a raised island around a level arrival tile.
    h.set(0, 0, 0, "air")
    h.set(0, -1, 0, VERDANT)
    for x, z in CARDINAL:
        h.clear(x, 0, z, 4)
        h.set(x, -1, z, TRACE)
    for u, v in SPOKES:
        h.fill(u * 6, 0, v * 2, u * 7, 4, v * 3, "lime_stained_glass")
        h.post(u * 7, 0, v * 2, 4, "green_stained_glass")
        h.set(u * 7, 2, v * 2, VERDANT)
        h.fill(u * 6, 5, v * 2, u * 7, 5, v * 3, TARNISH)
        puff(h, 2 * u, 0, 6 * v, "brown_mushroom_block", 4)
    for j in range(-3, 4):
        for i in (3, 4):
            g.set(i, i - 3, j, "mud_brick_stairs:facing=east")
        if not j % 2:
            g.set(6, 1, j, VERDANT)
    g.pin("flue", 6, 2, 0, VERDANT)
    for z in (-5, 5):
        puff(g, -2, 0, z, "brown_mushroom_block", 4)
    g.fill(8, 2, -3, 9, 6, 3, TARNISH)
    for z in range(-2, 3):
        g.set(8, 3, z, VERDANT)
        g.set(7, 3, z, "waxed_oxidized_copper_grate")
    # Narrow lit tunnel, with a through vent for the party to approach from two directions.
    rail = {
        "floor": SILT,
        "wall": LICHEN,
        "line": TRACE,
        "trim": BARK,
        "light": VERDANT,
        "stairs": "mud_brick_stairs",
        "ceiling": 4,
        "step": 4,
    }
    link(a, f.pos(0, 0, 7), g.pos(0, 0, -7), **rail)
    link(a, g.pos(-7, 0, 0), h.pos(7, 0, 0), **rail)
    link(
        a,
        f.pos(5, 0, 6),
        g.pos(5, 2, -4),
        radius=1,
        step=3,
        floor=TARNISH,
        wall=SILT,
        line=TRACE,
        trim="waxed_oxidized_copper_grate",
        light=FIRE,
        stairs="waxed_oxidized_cut_copper_stairs",
        ceiling=4,
    )
    a.path("菌道", f.pos(), f.pos(0, -2, 16), g.pos(), g.pos(-12, -1, 0), h.pos())
    a.path(
        "东侧通风道",
        f.pos(),
        f.pos(5, 0, 6),
        f.pos(5, -1, 16),
        g.pos(5, 2, -4),
        "flue",
        g.pos(),
    )
    a.path("环岛", h.pos(), h.pos(4, 0, 0), h.pos(0, 0, 4), h.pos(-4, 0, 0), h.pos())
