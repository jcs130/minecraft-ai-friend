"""The mine is one broken hoist, three shifts, two descents and a working proof track."""

import math
from itertools import product
from math import cos, pi, sin

from .model import CARDINAL, SPOKES, require, salt, span
from .routes import (
    COAL,
    FIRE,
    LAMP,
    OCHRE,
    PEARL,
    SHALE,
    TARNISH,
    TUFF,
    WOOD,
    link,
    path_link,
)

CROSS = "stripped_dark_oak_wood"
PIPE = "waxed_cut_copper"
IRON = "iron_block"
GLOW = "raw_gold_block"


def pit(f, index):
    # Excavation cuts follow the seam. The old village north of the first window stays accessible.
    r = (11, 11, 13)[index]
    for x in span(-r - 1, r + 1):
        for z in span(-r - 1, r + 1):
            if index == 0 and z <= -9:
                continue
            distance = math.hypot(x * 0.95, z * 1.07)
            rng = salt(x, index, z, 23)
            edge = r + 0.3 * sin(0.7 * x) + 0.55 * cos(0.52 * z)
            if distance > edge + 1.4:
                continue
            ceiling = min(
                (10, 6, 11)[index],
                (9, 7, 11)[index] - max(0, int(distance - r + 4)) + (rng % 3 == 0),
            )
            if distance >= edge:
                f.post(x, -2, z, ceiling + 1, SHALE)
                if rng % 3 == 0:
                    f.set(x, 1, z, GLOW if not index else "deepslate_iron_ore")
                continue
            f.post(x, ceiling, z, ceiling + 1, SHALE)
            f.post(x, -2, z, ceiling - 1, "air")
            y = 0
            if index == 0:
                if z < -3 and abs(x) >= 4:
                    y = 1 + int(z < -5)
                if z >= 8:
                    y = 1
            if index == 1:
                if z > 4:
                    y = min(2, z - 4)
                if x > 4 and z < -2:
                    y = 1
            if index == 2:
                if distance >= 7 and abs(x) >= 3 and z < 3:
                    y = 1 + int(distance >= 9)
                if abs(x) <= 3 and z < -5:
                    y = min(2, -z - 5)
            f.post(x, -3, z, y - 1, SHALE if not y else (TUFF if index else WOOD))
            if y and distance >= 9 and rng % 5 == 0:
                f.set(x, y - 1, z, PIPE)
            if distance > edge - 1.1:
                f.post(x, y, z, min(ceiling - 1, y + rng % 4), COAL)
                if rng % 5 == 2:
                    f.set(
                        x,
                        y + 2,
                        z,
                        (
                            (FIRE, GLOW),
                            (OCHRE, "raw_iron_block"),
                            (PEARL, "amethyst_block"),
                        )[index],
                    )
            if rng % 7 == 1 and distance > 4:
                f.set(
                    x,
                    ceiling,
                    z,
                    "deepslate_diamond_ore" if index == 2 else "deepslate_gold_ore",
                )
    # Solid supporting keels and differently pitched shoring, never a sealed rectangular vault.
    for x in (-7, 0, 7):
        if index == 0 and x == -7:
            continue
        t = f.loc(x, 0, 0, 1)
        y = (7, 5, 8)[index] - (x != 0)
        t.fill(-8, y, 0, 8, y, 0, CROSS)
        for d in (-1, 1):
            t.post(d * 7, 0, 0, y, CROSS)
            t.set(d * 6, y - 1, 0, PIPE)
            t.set(d * 5, y, 0, "polished_basalt")
        t.light(
            3 if x else -3, y - 2, 0, 1, "soul_lantern" if index == 2 else "lantern"
        )
    # Preserve the original exit markers and the mining equipment installed outside the rooms.
    for dx in range(-2, 3):
        for dz in range(-2, 3):
            f.post(dx, 0, dz, 3, "air")
            f.set(dx, -1, dz, "polished_deepslate")
    f.set(0, -1, 0, (OCHRE, LAMP, PEARL)[index])


def hoist(f):
    s = f.loc(-9, 0, -2)
    f.a.protect(*s.pos(-5, -3, -5), *s.pos(5, 104, 5))
    # Glass partitions cap both ends of an 81-block vertical sightline. No falling players or falling blocks.
    for y in range(-1, 82):
        for x, z in product(span(-3, 3), repeat=2):
            r = max(abs(x), abs(z))
            if r == 3:
                block = TUFF
                if y % 9 == 0:
                    block = CROSS
                if x == 3 and -1 <= z <= 1 and y in range(6):
                    block = "orange_stained_glass"
                if z == -3 and abs(x) <= 1 and y in range(5):
                    block = "glass"
                if abs(x) == abs(z):
                    block = "polished_basalt"
                if z == 0 and x == -3 and y % 7 == 3:
                    block = OCHRE
            elif y == -1:
                block = PIPE if r == 2 else LAMP
            elif y == 81:
                block = PIPE if r == 2 else "glass"
            elif r == abs(x) == abs(z) == 2:
                block = "chain"
            elif r == 2 and y % 9 == 0:
                block = PIPE
            else:
                block = "air"
            s.set(x, y, z, block)
    # Timber headframe, a wheel and a cable down to the level of the waiting shelter.
    g = s.loc(0, 82, 0)
    g.fill(-4, 0, -4, 4, 19, 4, "air")
    g.fill(-4, -2, -4, 4, -1, 4, TUFF)
    g.fill(-2, -1, -2, 2, -1, 2, PIPE)
    g.fill(-1, -1, -1, 1, -1, 1, "glass")
    g.fill(-1, -2, -1, 1, -2, 1, "glass")
    for x, z in SPOKES:
        for y in range(15):
            xx, zz = x * (4 - y // 6), z * 3
            g.set(xx, y, zz, PIPE if y % 4 == 0 else CROSS)
            if y % 6 == 5:
                g.set(xx - x, y, zz, CROSS)
        g.footing(4 * x, -3, 3 * z, TUFF, 8)
    for y in (5, 11, 15):
        width = 4 - y // 6
        for d in (-1, 1):
            g.fill(-width, y, d * 3, width, y, d * 3, CROSS)
            g.fill(d * width, y, -3, d * width, y, 3, CROSS)
            g.set(d * width, y - 1, -3, OCHRE)
        if y == 15:
            g.fill(-3, y, -3, 3, y, 3, TARNISH)
    g.fill(0, 11, -4, 0, 11, 4, IRON)
    for a in range(36):
        x = round(3 * cos(a * pi / 18))
        y = round(3 * sin(a * pi / 18))
        g.set(x, 11 + y, -4, PIPE)
    g.fill(-2, 11, -4, 2, 11, -4, CROSS)
    g.fill(0, 9, -4, 0, 13, -4, CROSS)
    g.set(0, 11, -4, OCHRE)
    # Gallery runs south of the existing rally point, not through the working farm underneath.
    for k in range(14):
        v = f.a.local((-157, 69, 986 - k))
        v.platform(-1, 0, 0, 1, 0, WOOD, 3)
        v.set(-2, -1, 0, PIPE)
        v.set(-2, 0, 0, CROSS)
        if k % 4 == 0:
            v.set(-2, 1, 0, OCHRE)
            v.footing(-2, -2, 0, TUFF, 10)
    for k in range(8):
        g.platform(k, 0, -15, k, -13, WOOD, 3)
        g.set(k, -1, -14, "waxed_exposed_cut_copper")
    for k in range(15):
        y = 15 - k // 3
        g.set(0, y, -4 - k, "chain")
        if k % 3 == 0:
            g.set(0, y - 1, -4 - k, "chain")
    g.fill(-2, 8, -18, 2, 8, -18, CROSS)
    for d in (-2, 2):
        g.post(d, 0, -18, 10, CROSS)
        g.set(d, 8, -18, OCHRE)
        g.footing(d, -1, -18, TUFF)
    g.mark("hoist_window")
    f.a.path(
        "井架检修栈桥",
        (-148, 68, 972),
        (-151, 69, 973),
        (-157, 69, 973),
        "hoist_window",
    )


def design(a):
    require(
        [r["center"] for r in a.rooms]
        == [[-148, -13, 989], [-120, -20, 989], [-120, -27, 959]],
        "mine survey",
    )
    a.site["hint"] = (
        "井底金轨。白玻璃井盖能看见井底。下井后可试运矿车，再沿双线铜阶到制动间和矿心。"
    )
    a.story(
        0,
        "旧站·沉金井",
        "南侧金轨两端任选一个亮铜闸发车，车到站且击倒洞穴蜘蛛可显形敌人。东侧铜阶与南廊都能下行。",
    )
    a.story(
        1,
        "熔炉·双鼓制动间",
        "站到两侧蓝灯可制动。北侧沿发光铜阶下到矿心，后排可走南侧高台。",
    )
    a.story(
        2,
        "矿心·晶壳王座",
        "在紫晶石笋两侧换位。震地时远离震源，或到正东、西蓝灯获得减伤。",
    )
    first, brake, heart = [a.room(i) for i in range(3)]
    for i, f in enumerate((first, brake, heart)):
        pit(f, i)
    hoist(first)
    first.platform(-2, 0, -9, 2, -3, WOOD, 4)
    first.fill(0, -1, -6, 0, -1, -2, PIPE)
    for side in (-1, 1):
        first.fill(side * 3, 0, -8, side * 3, 3, -7, "tinted_glass")
        first.fill(
            side * 4, 1, -8, side * 4, 2, -8, (OCHRE, GLOW, "deepslate_gold_ore")
        )
        first.set(side * 5, 0, -4, IRON)
        first.set(side * 5, 1, -4, PIPE)
        first.light(side * 5, 2, -4)
        first.fill(side * 3, -1, 4, side * 6, -1, 4, "yellow_terracotta")
    # Dedicated test road beside the old relic track. Both buffers have real collision.
    first.platform(-7, 0, 5, 7, 5, PIPE, 3)
    for x in span(-6, 6):
        first.set(x, -1, 5, "redstone_block")
        first.set(x, 0, 5, "powered_rail:shape=east_west,powered=true")
    for side in (-1, 1):
        first.post(side * 7, 0, 5, 1, "polished_blackstone_bricks")
        first.set(side * 7, 2, 5, OCHRE)
    # The main stair and the offset conveyor are both traversable from either end.
    stairs = {
        "floor": SHALE,
        "wall": TUFF,
        "line": PIPE,
        "trim": CROSS,
        "light": OCHRE,
        "stairs": "waxed_cut_copper_stairs",
    }
    link(a, first.pos(6, 0, 0), brake.pos(-6, 0, 0), **stairs)
    path_link(
        a,
        [
            first.pos(5, 0, 6),
            first.pos(5, 0, 10),
            brake.pos(-5, 2, 10),
            brake.pos(-5, 2, 7),
        ],
        floor=WOOD,
        wall=SHALE,
        line="orange_terracotta",
        trim=PIPE,
        light=FIRE,
        radius=1,
        ceiling=4,
        stairs="deepslate_brick_stairs",
    )
    for d in (-1, 1):
        first.platform(d * 5, 0, 2, d * 6, 4, PIPE, 3)
        first.pin("departure" + ("West" if d < 0 else "East"), d * 5, 0, 3, OCHRE)
        brake.platform(d * 5, 0, 2, d * 6, 4, PIPE, 3)
        for z in (-4, 6):
            x = d * 5
            for dx, dz in CARDINAL:
                brake.post(x + dx, 0, z + dz, 4, PIPE)
                brake.set(x + dx, 2, z + dz, ("polished_basalt", FIRE))
            brake.post(x, 0, z, 5, IRON)
        brake.pin("brake" + str(d), d * 6, 0, 3, LAMP)
        heart.pin("shelter" + str(d), d * 6, 0, 0, LAMP)
    brake.platform(-4, 2, 6, -2, 8, WOOD, 3)
    brake.platform(-3, 1, 5, -1, 5, PIPE, 3)
    brake.platform(-3, 0, 3, -1, 4, SHALE, 3)
    link(a, brake.pos(0, 0, -5), heart.pos(0, 0, 7), **stairs)
    # The crystal crown is higher than the arena and lit from within.
    for x, z in ((-8, 5), (8, 5), (-7, -6), (7, -6), (-3, -9), (3, -9)):
        y = 3 + salt(x, 0, z, 6)
        for dx, dz in CARDINAL:
            heart.post(x + dx, -1, z + dz, y // 2, "amethyst_block")
            heart.set(x + dx, y // 2, z + dz, "purple_stained_glass")
        heart.post(x, -1, z, y, "amethyst_block")
        heart.set(x, y - 1, z, PEARL)
        heart.set(x, y, z, "magenta_stained_glass")
    heart.wreath(0, -1, 0, 3, "amethyst_block")
    heart.set(0, -1, 0, PEARL)
    for i in (-1, 1):
        for z in (-2, 2):
            heart.set(2 * i, -1, z, LAMP)
    a.path("开闸", first.pos(), "departureWest", "departureEast")
    a.path(
        "双层铜阶",
        first.pos(),
        first.pos(10, -2, 0),
        brake.pos(),
        brake.pos(0, -3, -13),
        heart.pos(),
    )
    a.path(
        "运矿检修廊",
        first.pos(),
        first.pos(5, 0, 10),
        brake.pos(-5, 2, 10),
        brake.pos(),
    )
    for i in (-1, 1):
        a.path("制动闸", brake.pos(), "brake" + str(i))
    for i in (-1, 1):
        a.path("避震区", heart.pos(), "shelter" + str(i))
