"""Wind observatory above the cloud deck. Suspended keels, a sheltered stair and an exposed windway."""

import math
from itertools import product

from .model import CARDINAL, SPOKES, span
from .routes import DIRS, LAMP, OCHRE, PEARL, TARNISH, VERDANT, fluted, link

PORCELAIN = ("quartz_bricks", "smooth_quartz", "smooth_quartz", "white_concrete")
SKIN = "cyan_terracotta"
BRASS = "waxed_cut_copper"
FIN = "warped_planks"
AIRGLASS = "light_blue_stained_glass"
ROD = "quartz_pillar"
RIB = "end_stone_bricks"


def keel(f, shape):
    for x, z in product(span(-11, 11), repeat=2):
        i, j = abs(x), abs(z)
        rim = max(i, j, i + j - 6)
        if shape == 0:
            rim = max(rim, i + j // 2 - 2)
        if shape == 1:
            rim = max(i, j, i + j - 9)
        if rim > 10:
            continue
        f.clear(x, -1, z, 12)
        bottom = -3 - max(0, (8 - rim) // 2)
        if rim < 3:
            bottom -= 3 - rim
        f.post(x, bottom, z, -2, PORCELAIN)
        f.set(x, bottom, z, BRASS if rim in (4, 10) else SKIN)
        if rim < 2:
            f.set(x, bottom, z, LAMP)
        f.set(x, -1, z, SKIN if i == 0 or j == 0 or rim == 9 else PORCELAIN)
        if rim == 10:
            f.set(x, 0, z, BRASS)
            f.set(x, 1, z, AIRGLASS)
            if (i + j) % 3 == 0:
                f.set(x, 1, z, LAMP)
        if rim == 6 and (i == 0 or j == 0):
            f.set(x, -1, z, OCHRE)
    for u, v in SPOKES:
        f.post(6 * u, -8, 6 * v, 0, ROD)
        f.set(6 * u, -9, 6 * v, LAMP)
        f.post(6 * u, -12, 6 * v, -10, "chain")
        f.set(6 * u, -13, 6 * v, BRASS)


def turbine(f, r):
    for u, v in CARDINAL:
        for j in range(1, r + 1):
            n = int(j > r * 0.45) + int(j > r * 0.8)
            for t in range(-1, n + 1):
                f.set(
                    u * j - v * t, v * j + u * t, 0, TARNISH if t == -1 else "cyan_wool"
                )
    f.fill(-1, -1, 0, 1, 1, 0, BRASS)
    f.set(0, 0, 1, OCHRE)
    f.set(0, 0, -1, OCHRE)


def court(f):
    f.wreath(0, -1, 0, 5, TARNISH)
    for u, v, label, m in (
        (1, 0, "east", OCHRE),
        (0, 1, "south", VERDANT),
        (-1, 0, "west", PEARL),
    ):
        f.pin(label, 4 * u, 0, 4 * v, m)
        f.set(5 * u, -1, 5 * v, m)
    for s in (-1, 1):
        fluted(f, s * 4, -4, 0, 9, SKIN, ROD, BRASS, LAMP)
        f.fill(s * 5, 0, 6, s * 6, 10, 7, ROD)
        f.set(s * 5, 3, 6, BRASS)
        f.set(s * 5, 8, 6, LAMP)
    f.fill(-6, 9, 7, 6, 10, 7, RIB)
    turbine(f.loc(0, 9, 6), 6)
    for k in (-1, 1):
        for i in range(6):
            f.post(k * (9 + i), 1 + i, 1, 3 + i, FIN)
            f.set(k * (9 + i), 1 + i, 2, BRASS)
            f.set(k * (9 + i), 1 + i, 0, TARNISH)


def tower(f):
    # Two mezzanines and open arrow lights around the outer wall.
    for turn in range(4):
        g = f.loc(turn=turn)
        for i in range(-6, 7):
            if abs(i) >= 4:
                g.fill(i, 0, 9, i, 13, 10, PORCELAIN)
                for h in (1, 6, 10):
                    if abs(i) == 5:
                        g.fill(i, h, 9, i, h + 2, 10, AIRGLASS)
                continue
            g.fill(i, 8, 9, i, 13, 10, PORCELAIN)
            g.set(i, 12, 9, SKIN)
        for i in (-4, 4):
            fluted(g, i, 7, -1, 16, RIB, ROD, BRASS, LAMP)
        g.arch(0, 0, 8, 9, 4, SKIN, BRASS, PEARL)
        g.arch(0, 9, 8, 5, 4, PORCELAIN, RIB, SKIN)
        if turn in (2, 3):
            g.platform(-4, 2, 5, 4, 8, FIN, 5)
            for i in (-2, -1, 0, 1, 2):
                for d in (0, 1):
                    g.set(i, d - 1, 3 + d, FIN)
                    g.set(i, d, 3 + d, "warped_stairs:facing=" + DIRS[(turn + 1) % 4])
            g.pin("loft" + str(turn), 0, 2, 6, OCHRE)
        else:
            for x in (-4, 4):
                fluted(g, x, 4, 0, 4, SKIN, ROD, BRASS)
    for y, r, m in (
        (14, 11, BRASS),
        (15, 10, FIN),
        (16, 9, TARNISH),
        (17, 8, SKIN),
        (18, 7, PORCELAIN),
        (19, 5, BRASS),
        (20, 4, LAMP),
    ):
        f.wreath(0, y, 0, r, m, max(0, r - 2))
    for i, j in SPOKES:
        f.post(i * 7, 0, j * 7, 16, ROD)
        f.set(i * 7, 17, j * 7, OCHRE)
    f.fill(-2, 20, -2, 2, 20, 2, AIRGLASS)
    f.post(0, 16, 0, 24, ROD)
    f.set(0, 15, 0, LAMP)
    f.set(0, 25, 0, OCHRE)


def dial(f):
    for i in range(-4, 5):
        for j in range(-4, 5):
            if i * i + j * j < 14:
                f.post(i, -11, j, -1, AIRGLASS)
    f.wreath(0, -1, 0, 5, BRASS)
    f.wreath(0, -1, 0, 8, FIN)
    for u, v in SPOKES:
        x, z = 5 * u, 5 * v
        fluted(f, x, z, 0, 7, FIN, ROD, BRASS, PEARL)
        f.pin("shelter" + str(u) + str(v), x - u, 0, z, OCHRE)
    # Broken brass regulators around the scope. Both sides are solid underfoot.
    for k in (-1, 1):
        for u, v in product(span(-8, 8), repeat=2):
            if 6.5 < math.hypot(u, v) < 7.7 and v != 0:
                f.set(u, 7 + v, 7 * k, BRASS if u % 3 else SKIN)
        f.post(0, 0, k * 7, 14, ROD)
        f.set(0, 7, k * 7, LAMP)
    f.fill(-10, 13, 0, 9, 13, 0, "stripped_warped_stem:axis=x")
    f.fill(-8, 13, 0, -6, 15, 0, OCHRE)
    f.fill(7, 12, 0, 9, 14, 0, FIN)
    f.post(0, 10, 0, 17, TARNISH)
    f.set(0, 9, 0, VERDANT)


def design(a):
    f, g, h = (a.room(i) for i in range(3))
    a.site["hint"] = (
        "云上三塔。依次踩东、南、西色灯。北行可走露天风道或西侧肋廊。离开塔楼向西上瞭望台。"
    )
    a.story(
        0,
        "风向仪·三色标",
        "东面金灯、南面青灯、再到西面白灯，可分头接力。清场后往北登塔。",
    )
    a.story(1, "百叶风塔", "北窗和东窗有射台。用楼梯上去解决远程哨兵，回中庭向西出塔。")
    a.story(
        2,
        "天极航盘",
        "玻璃下是云海。四根日晷柱可以挡箭，先清射手，等守卫换位停下再打。",
    )
    a.protect(*f.pos(-15, -14, -12), *f.pos(15, 18, 12))
    a.protect(*g.pos(-12, -14, -12), *g.pos(12, 26, 12))
    a.protect(*h.pos(-12, -14, -12), *h.pos(12, 19, 12))
    for i, r in enumerate((f, g, h)):
        keel(r, i)
    court(f)
    tower(g)
    dial(h)
    a.path("三色风标", f.pos(), "east", "south", "west")
    rail = {
        "floor": PORCELAIN,
        "wall": RIB,
        "line": SKIN,
        "trim": BRASS,
        "light": OCHRE,
        "stairs": "quartz_stairs",
    }
    link(a, f.pos(0, 0, -7), g.pos(0, 0, 7), open_air=True, step=4, **rail)
    link(a, g.pos(-7, 0, 0), h.pos(7, 0, 0), open_air=True, **rail)
    # A sheltered walk with a full roof and portholes. No shortcuts through the air.
    link(
        a,
        f.pos(-7, 0, -6),
        g.pos(-7, 0, 6),
        ceiling=4,
        step=4,
        radius=1,
        floor=FIN,
        wall=SKIN,
        trim=RIB,
        line=BRASS,
        light=LAMP,
        stairs="warped_stairs",
    )
    for t in range(3, 18):
        if t % 4 == 0:
            continue
        y = round(t / 3)
        for x in (-9, -5):
            f.post(x, y + 1, -6 - t, y + 2, AIRGLASS)
    for x in (-7, 0):
        a.path(
            "肋廊" if x else "露天风道",
            f.pos(),
            f.pos(x, 0, -6),
            f.pos(x, 4, -17),
            g.pos(x, 0, 6),
            g.pos(),
        )
    a.path("内侧射台", g.pos(), "loft2", "loft3")
    a.path("西风栈桥", g.pos(), g.pos(-18, 4, 0), h.pos())
    a.path("天极观测", h.pos(), "shelter-1-1", "shelter11")
