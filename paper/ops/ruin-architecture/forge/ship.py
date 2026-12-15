"""A wreck broadside to the assembly pier, with separate hull and fighting decks."""

import math
from itertools import product

from .model import span
from .routes import OCHRE, WOOD

TAR = "dark_oak_planks"
SPAR = "stripped_dark_oak_log"
CASK = ("stripped_oak_wood", "stripped_spruce_wood", "spruce_planks")
RIG = "dark_oak_fence"
SAIL = ("black_wool", "black_wool", "gray_wool", "black_wool")
ENAMEL = "red_terracotta"


def pier(f):
    for x, z in product(span(-10, 10), span(-10, 10)):
        if abs(z) + abs(x) > 16:
            continue
        f.clear(x, 0, z, 11)
        f.set(x, -1, z, WOOD if abs(x) % 4 else "stripped_spruce_log:axis=z")
        if max(abs(x), abs(z)) >= 10 or abs(x) + abs(z) >= 16:
            if z >= 9 and abs(x) < 8:
                continue
            f.set(x, 0, z, TAR)
            if (x + z) % 4 == 0:
                f.post(x, -6, z, 1, SPAR)
                f.light(x, 2, z)
        if abs(x) % 5 == 0 and abs(z) % 5 == 0:
            f.post(x, -6, z, -1, SPAR)
    for side in (-1, 1):
        x = 5 * side
        f.pin("hawser" + str(side), x, 0, 0, "waxed_cut_copper")
        f.post(7 * side, 0, 0, 5, SPAR)
        f.fill(7 * side, 5, 0, 7 * side, 5, 5, "stripped_spruce_log:axis=z")
        f.post(7 * side, 2, 5, 4, "chain")
        f.set(7 * side, 1, 5, "stripped_oak_wood")
        f.set(7 * side, 5, -1, OCHRE)
        for dx, z in ((4, -5), (3, 5), (8, -6)):
            f.fill((dx - 1) * side, 0, z, dx * side, 1, z + 1, CASK)
            f.set(dx * side, 2, z, "hay_block")
        for i in range(10, 16):
            y = (i - 9) // 2
            f.platform(-2, y, i, 2, i, WOOD, 4)
            f.post(3 * side, y - 2, i, y, TAR)
            f.set(0, y - 1, i, ENAMEL if i % 3 else OCHRE)


def hull(f):
    for z in range(14, 65):
        width = min(10, 2 + (z - 14), 4 + (64 - z))
        deck = 3 + min(3, max(0, (z - 36) // 3))
        f.fill(-width, -6, z, width, deck + 6, z, "air")
        # Always fill below the bilge, including where the wreck narrows at the bow.
        for x in range(-width, width + 1):
            outside = width - abs(x)
            f.post(x, -6, z, -2, TAR)
            f.set(x, -2, z, "stripped_dark_oak_log:axis=x" if z % 4 == 0 else WOOD)
            f.set(x, deck - 1, z, "birch_planks" if abs(x) == 3 else WOOD)
            if outside == 0:
                f.post(x, -5, z, deck, TAR)
                f.set(x, -3, z, ENAMEL)
                f.set(x, deck - 2, z, "cut_copper")
                if z % 4 == 1:
                    f.post(x, -1, z, deck, SPAR)
                    f.set(x, deck + 1, z, SPAR)
                    f.light(x, deck + 2, z)
                elif z % 4 == 3:
                    f.set(x, 0, z, "cyan_stained_glass")
            elif outside == 1 and z % 4 == 1:
                f.post(x, -1, z, deck - 2, "stripped_spruce_log")
                f.set(x, 0, z, OCHRE)
        if z in (14, 64):
            f.fill(-width, -1, z, width, deck - 2, z, SPAR)
        if z % 4 == 0:
            f.set(0, deck - 1, z, OCHRE)
            f.set(0, -2, z, OCHRE)
        elif z < 55:
            f.set(0, deck - 1, z, ENAMEL)
    # Bow bridge and sides. A second entrance passes the waterline into the hold.
    for z in range(14, 19):
        f.platform(-2, 3, z, 2, z, WOOD, 4)
        for side in (-1, 1):
            f.set(3 * side, 3, z, TAR)
    for z in range(10, 23):
        y = 0 if z < 14 else -1
        f.platform(4, y, z, 6, z, "stripped_oak_log:axis=x", 3)
        f.fill(4, y - 2, z, 6, y - 2, z, TAR)
        if z <= 19:
            for x in (3, 7):
                f.post(x, -3, z, y, TAR)
                if z in (11, 17):
                    f.set(x, y + 1, z, OCHRE)
    # Two hatches. Do not cross the keel or the main gangway.
    for z, x, sign, top in ((23, 5, 1, 3), (43, -5, -1, 4)):
        for i in range(top + 3):
            y = min(top, i - 1)
            t = z + i * sign
            if x < 0:
                y = min(max(0, (t - 36) // 3) + 3, y)
            f.platform(x - 1, y, t, x + 1, t, WOOD, 5)
            f.set(x, y - 1, t, OCHRE if i in (0, top + 1) else "birch_planks")
            if y < 3:
                f.fill(x - 1, y + 4, t, x + 1, 7, t, "air")
                for u in (-2, 2):
                    if x > 0 or t < 39:
                        f.set(x + u, 3, t, RIG)
    for side in (-1, 1):
        for z in (31, 36, 46, 51):
            f.fill(side * 2, -1, z, side * 3, 0, z + 1, CASK)
        for z in (21, 32, 47, 53):
            x = 7 * side
            y = 3 if z < 37 else 6
            f.fill(x, y, z, x + side, y + 1, z + 1, TAR)
            f.fill(x, y + 1, z, x + side * 2, y + 1, z, "polished_blackstone_wall")
            f.set(x, y + 2, z, SPAR)
    f.pin("gangway", 5, 0, 11, OCHRE)
    f.pin("cargo", 5, -1, 22, OCHRE)
    f.pin("sternLadder", -5, -1, 43, OCHRE)


def mast(f, x, y, z, width, height, turn):
    m = f.loc(x, y, z)
    m.post(0, -y - 1, 0, height, SPAR)
    m.fill(-1, height - 3, -1, 1, height - 3, 1, TAR)
    m.set(0, height + 1, 0, OCHRE)
    for i in range(-width, width + 1):
        offset = round(i * turn / 4)
        m.set(i, height - 4, offset, "stripped_spruce_log:axis=x")
        for j in range(1, 10):
            if j >= 8 and (i + width) % 5 == 1:
                continue
            wave = round(2.2 * math.sin(j * math.pi / 10))
            mark = abs(i) + abs(j - 5)
            m.set(
                i,
                height - 4 - j,
                offset + wave,
                "white_wool" if mark in (0, 3) else SAIL,
            )
    for side in (-1, 1):
        for i in range(width + 1):
            h = height - 4 - round(i * 1.25)
            m.post(i * side, h, side * 3, h + 1, "chain")
    for u in range(1, 7):
        h = height - (u // 4)
        m.fill(u, h - 1, 0, u, h, 0, "red_wool")


def stern(f):
    f.fill(-7, 6, 57, 7, 11, 57, TAR)
    f.fill(-7, 6, 62, 7, 11, 62, TAR)
    for side in (-1, 1):
        for z in range(55, 63):
            f.post(7 * side, 6, z, 11, SPAR)
            if z % 2 == 0:
                f.post(7 * side, 7, z, 9, "orange_stained_glass")
        for x in range(3, 7):
            for z in (57, 62):
                f.post(side * x, 7, z, 9, "yellow_stained_glass")
        f.post(3 * side, 6, 55, 11, SPAR)
        f.light(3 * side, 9, 54, 1)
        f.set(3 * side, 11, 54, TAR)
        f.fill(4 * side, 6, 59, 6 * side, 6, 60, "bookshelf")
    f.fill(-1, 6, 57, 1, 9, 57, "air")
    f.fill(-7, 11, 55, 7, 11, 62, TAR)
    for i in range(4):
        f.fill(i - 7, 12 + i, 55, 7 - i, 12 + i, 62, "dark_oak_planks")
    f.fill(-7, 12, 55, 7, 12, 55, "waxed_cut_copper")
    f.set(0, 11, 59, OCHRE)
    f.set(0, 6, 56, SPAR)
    for x, y in product(span(-2, 2), repeat=2):
        if 2 < x * x + y * y < 6:
            f.set(x, 8 + y, 56, "waxed_exposed_cut_copper")
    f.set(0, 8, 56, OCHRE)


def design(a):
    f, g, h = (a.room(i) for i in range(3))
    a.site["hint"] = (
        "黑帆号在东码头外搁浅。前桅红线直上甲板，右舷黄灯贴水进入货舱。沿船脊向南夺舵。"
    )
    a.story(
        0,
        "缆桩·双吊臂",
        "东西铜盘各踩一次。南边红线登船，东侧黄灯栈道潜入货舱后走右侧舷梯。",
    )
    a.story(
        1,
        "前桅·货舱暗道",
        "在横帆下切到桅杆背面。两道舱梯相通，清场后沿红线往南上舵楼。",
    )
    a.story(2, "艉楼·黑帆之舵", "从两侧舷炮中间穿过。船长高速冲锋后，绕着舵轮打回身。")
    a.protect(*f.pos(-12, -7, -11), *f.pos(12, 29, 66))
    pier(f)
    hull(f)
    mast(f, -3, 3, 26, 7, 21, 1)
    mast(f, 2, 5, 43, 8, 22, -1)
    stern(f)
    for x in (-4, 4):
        g.fill(x, 0, 4, x + 1, 1, 5, CASK)
        h.fill(x, 0, -2, x + 1, 1, -1, "hay_block")
    a.path("断双缆", f.pos(), "hawser-1", "hawser1")
    a.path("甲板突击", f.pos(), f.pos(0, 3, 18), g.pos(), h.pos())
    a.path("贴水入舱", f.pos(), "gangway", "cargo", g.pos())
    a.path("双舷梯", "cargo", "sternLadder", f.pos(-5, 3, 38), h.pos())
