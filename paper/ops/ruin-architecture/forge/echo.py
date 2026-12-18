"""Three silhouettes at the far shore: a tuning fork, a breached keep and a split lunar crown."""

import math
from itertools import product

from .model import SPOKES, require, span
from .routes import PEARL, SHALE, fluted

VOID = ("polished_blackstone", "blackstone", "polished_blackstone_bricks", "obsidian")
AMETHYST = "amethyst_block"
LILAC = ("purpur_block", "purpur_block", "purpur_pillar", "purpur_block")
GLEAM = "purple_stained_glass"
CHAR = "crying_obsidian"
SILK = "magenta_glazed_terracotta"


def shore(f, phase):
    # Facets run all the way down to the lake, with mullions showing in the water.
    for x, z in product(span(-11, 11), repeat=2):
        i, j = abs(x), abs(z)
        if phase == 0 and (z >= 9 or i + j > 15):
            continue
        if max(i, j) > 10 or i + j > (16 if phase != 2 else 14):
            continue
        edge = max(i, j, i + j - (6 if phase != 2 else 4))
        raised = phase == 1 and max(i, j) >= 6 and (x >= 5 or z <= -5)
        y = min(2, max(0, edge - 5)) if raised else 0
        f.clear(x, -1, z, 12)
        f.post(x, 60 - f.y, z, y - 2, VOID if edge >= 8 else SHALE)
        material = VOID if edge in (5, 10) else LILAC
        if edge == 9 or i == j:
            material = AMETHYST
        if phase == 2 and 3 <= i <= 5 and j < 6:
            f.post(x, -3, z, -1, GLEAM)
            f.set(x, -4, z, PEARL if (x + z) % 4 == 0 else CHAR)
            material = "tinted_glass"
        f.set(x, y - 1, z, material)
        if edge == 10:
            h = (x * 3 + z) % 5
            f.set(x, y, z, VOID)
            if h == 1:
                f.set(x, y + 1, z, AMETHYST)
                f.set(x, y + 2, z, PEARL)
            if not h:
                f.post(x, 60 - f.y, z, y - 1, "polished_basalt")
    if phase == 0:
        for i in range(-6, 7):
            f.set(i, 0, 8, VOID)
            if i in (-5, 0, 5):
                f.set(i, 1, 8, PEARL)
    for i, j in SPOKES:
        x, z = i * 4, j * 4
        height = 3 + (phase + i + j) % 3
        fluted(
            f,
            x,
            z,
            0,
            height,
            "chiseled_polished_blackstone",
            "purpur_pillar",
            VOID,
            CHAR,
        )
        f.set(x, height + 1, z, PEARL)


def fork(f):
    for q in (-1, 1):
        x = q * 4
        f.fill(x - 1, 0, -8, x + 1, 7, -6, VOID)
        f.fill(x, 2, -6, x, 8, -6, "purpur_pillar")
        for y in range(8, 13):
            k = x - q * ((y - 8) // 2)
            f.fill(k - 1, y, -8, k + 1, y, -7, VOID)
            f.set(k, y, -6, AMETHYST)
        f.set(q * 2, 13, -7, PEARL)
        for y in (1, 4, 7):
            f.set(x, y, -6, CHAR)
    for x, z in ((-8, 3), (-8, -2), (6, 6)):
        fluted(f, x, z, 0, 8, VOID, "polished_basalt", AMETHYST, PEARL)
    f.wreath(0, -1, 0, 3, AMETHYST)
    f.pin("silence", 0, 0, 0, PEARL)
    f.set(0, 11, -7, CHAR)
    for y in (10, 12):
        f.set(0, y, -7, "end_rod:facing=" + ("up" if y == 12 else "down"))


def ramparts(f):
    for q in (-1, 1):
        for x, z in ((q * 6, -8), (8, q * 6)):
            f.fill(x - 1, 2, z - 1, x + 1, 9, z + 1, VOID)
            f.fill(x - 1, 6, z - 1, x + 1, 6, z + 1, AMETHYST)
            f.fill(x, 10, z, x, 12 + q, z, "purpur_pillar")
            f.set(x, 13 + q, z, PEARL)
    f.loc(0, 2, -9).arch(0, 0, 0, 9, 6, VOID, "polished_blackstone_bricks", PEARL)
    f.loc(9, 2, 0, 1).arch(0, 0, 0, 8, 6, VOID, LILAC, PEARL)
    for i in range(-4, 5):
        if abs(i) == 4:
            continue
        f.set(i, 1, -5, "purpur_stairs:facing=north")
        f.set(5, 1, i, "purpur_stairs:facing=east")
        f.set(i, 0, -5, LILAC)
        f.set(5, 0, i, LILAC)
        f.set(i, 0, -4, "purpur_stairs:facing=north")
        f.set(4, 0, i, "purpur_stairs:facing=east")
    for i in (-3, 0, 3):
        f.set(i, 1, -6, LILAC)
        f.set(6, 1, i, LILAC)
        f.set(i, 1, -7, AMETHYST)
        f.set(7, 1, i, AMETHYST)
    f.pin("balconyN", 0, 2, -7, PEARL)
    f.pin("balconyE", 7, 2, 0, PEARL)
    for q in (-1, 1):
        f.post(-6, 0, 4 * q, 5, VOID)
        f.set(-6, 6, 4 * q, AMETHYST)


def regalia(f):
    # A fragmented ring on a vertical plane. Central gap frames an eye.
    for u, v in product(span(-8, 8), repeat=2):
        r = math.hypot(u, v)
        if 5.7 < r <= 8.1 and (abs(u) + v) % 17 != 9:
            f.set(u, 9 + v, 8, AMETHYST if r <= 6.6 else VOID)
            if r > 7.1:
                f.set(u, 9 + v, 7, CHAR if (u + v) % 5 == 1 else LILAC)
    for q in (-1, 1):
        f.fill(q * 5 - 1, 0, 7, q * 5 + 1, 6, 8, VOID)
        f.post(q * 5, 1, 6, 5, CHAR)
        f.set(q * 5, 6, 6, PEARL)
        f.pin("fracture" + str(q), q * 6, 0, 1, PEARL)
        for i in range(3):
            f.fill(
                q * 8, i * 4 + 1, -2 + i, q * 8, i * 4 + 3, -1 + i, "polished_basalt"
            )
            f.set(q * 8, i * 4 + 2, -1 + i, PEARL)
    f.fill(-2, 9, 8, 2, 9, 8, PEARL)
    f.post(0, 7, 8, 11, AMETHYST)
    f.set(0, 9, 8, CHAR)
    f.wreath(0, -1, 0, 3, VOID)
    f.set(0, -1, 0, PEARL)


def span_bridge(a, f, g, turn, heights):
    s = f.loc(turn=turn - 1)
    path = []
    for i in span(0, 28):
        y = heights[min(7, (i + 2) // 4)] - f.y
        if i and i % 4 == 0 and i < 28:
            path.append(s.pos(0, y, i))
        if i < 2 or i > 26:
            continue
        for x in range(-2, 3):
            s.clear(x, y, i, 6)
            s.post(x, y - 2, i, y - 1, VOID if i % 4 == 0 else LILAC)
            if 8 <= i <= 21 and abs(x) == 1:
                s.set(x, y - 1, i, GLEAM)
        s.set(0, y - 1, i, PEARL if i % 4 == 0 else AMETHYST)
        if i < 7 or i > 21:
            continue
        for k in (-1, 1):
            s.clear(k * 3, y, i, 6)
            s.post(k * 3, y - 3, i, y, VOID)
            if i % 4 == 0:
                s.set(k * 3, y + 1, i, PEARL)
            if i in (8, 20):
                s.post(3 * k, 60 - f.y, i, y + 5, "polished_basalt")
                s.set(3 * k, y + 4, i, PEARL)
        if i in (8, 20):
            s.arch(0, y, i, 7, 3, VOID, LILAC, PEARL)
        if i == 14:
            s.arch(0, y, i, 6, 3, "purpur_pillar", VOID, PEARL)
            s.light(0, y + 4, i, 1, "soul_lantern")
    a.path("回声东廊" if turn == 0 else "南钟桥", f.pos(), *path, g.pos())


def design(a):
    a.site["hint"] = (
        "湖上城门通向东北角卫所。循紫灯先东后南。卫所留意两侧增援，末室要先破投影，再打本体。"
    )
    a.story(0, "音叉水门", "先打流浪者，再到中央白灯收回声。顺紫晶东桥登城。")
    a.story(
        1,
        "断垣·双层射台",
        "首波在下层。沿东北内阶上射台，侧援出现时借两根黑柱换位。清场后向南下桥。",
    )
    a.story(2, "蚀月双座", "裂光两侧各有柱脚。先破执政官投影，留出冲刺空间躲第二阶段。")
    f, g, h = [a.room(i) for i in range(3)]
    require(
        [f.pos(), g.pos(), h.pos()] == [(-64, 66, 366), (-36, 71, 366), (-36, 67, 394)],
        "echo routes moved",
    )
    a.protect(-45, 82, 357, -27, 86, 375)
    a.protect(-45, 79, 397, -27, 85, 403)
    for i, r in enumerate((f, g, h)):
        shore(r, i)
    fork(f)
    ramparts(g)
    regalia(h)
    span_bridge(a, f, g, 0, [66, 67, 67, 68, 69, 70, 70, 71])
    span_bridge(a, g, h, 1, [71, 70, 70, 69, 69, 68, 68, 67])
    a.path("卫所登楼", g.pos(), "balconyN", "balconyE", g.pos())
    a.path("裂隙两翼", h.pos(), "fracture-1", "fracture1")
