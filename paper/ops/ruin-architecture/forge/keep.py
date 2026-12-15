"""A first-floor citadel shown in section. Look across the inner moat to see the red pennant."""

from .model import SPOKES
from .routes import LAMP, OCHRE, PEARL, STONE, WOOD, fluted, link

WALL = ("sandstone", "smooth_sandstone", "cut_sandstone", "cut_sandstone", "terracotta")
RUNE = "chiseled_sandstone"
BIND = "red_terracotta"
ROSE = "red_glazed_terracotta"
POST = "stripped_dark_oak_log"
WHITE = "white_terracotta"


def bay(f, phase):
    high = 10 if phase != 2 else 8
    f.fill(-10, -3, -10, 10, high + 1, 10, WALL)
    f.fill(-9, 0, -9, 9, high - 1, 9, "air")
    for i in range(-9, 10):
        f.set(0, -1, i, ROSE if i % 4 else OCHRE)
        f.set(i, -1, 0, ROSE if i % 4 else OCHRE)
        if i % 4 == 0:
            f.fill(i, high - 1, -9, i, high - 1, 9, "stripped_dark_oak_log:axis=z")
            for z in (-6, 6):
                f.light(i, high - 4, z, 2, "lantern")
        for s in (-1, 1):
            f.set(i, 2, s * 10, WHITE)
            f.set(i, high - 3, s * 10, BIND)
            f.set(s * 10, high - 3, i, BIND)
    for sx, sz in SPOKES:
        fluted(f, 6 * sx, 6 * sz, 0, high - 1, RUNE, "cut_sandstone", POST, OCHRE)
    if phase == 0:
        for q in (-1, 1):
            f.fill(5, 0, 3 * q, 6, 6, 8 * q, WALL)
            f.post(5, 1, q * 3, 6, BIND)
            f.post(4, 2, q * 4, 4, "red_wool")
            f.set(4, 3, q * 4, OCHRE)
        f.loc(5, 0, 0, 1).arch(0, 0, 0, 6, 3, RUNE, POST, OCHRE)
        f.pin("bait", -6, 0, 0, RUNE)
    elif phase == 1:
        f.platform(6, 2, -6, 8, 6, RUNE, 6)
        f.platform(-2, 2, 6, 8, 8, RUNE, 6)
        for u in range(-2, 3):
            f.set(4, 0, u, "sandstone_stairs:facing=east")
            f.set(5, 0, u, WALL)
            f.set(5, 1, u, "sandstone_stairs:facing=east")
            f.set(-4, 0, 6 + u // 2, "sandstone_stairs:facing=east")
            f.set(-3, 0, 6 + u // 2, WALL)
            f.set(-3, 1, 6 + u // 2, "sandstone_stairs:facing=east")
        f.pin("lookout", 7, 2, 0, OCHRE)
        f.pin("parapet", 0, 2, 7, OCHRE)
        for x, z in ((-4, -4), (4, 4), (-5, 3)):
            f.fill(x, 0, z, x + 1, 2, z + 1, POST)
            f.set(x, 2, z, OCHRE)
    else:
        for i in (-5, -2, 2, 5):
            f.fill(i - 1, 0, -9, i + 1, 7, -8, WHITE)
            f.post(i, 2, -8, 6, "red_wool")
            f.set(i, 4, -8, OCHRE)
        f.fill(-8, 0, -7, 8, 0, -6, BIND)
        f.fill(-7, 1, -7, 7, 1, -7, WHITE)
        for u, v in SPOKES:
            fluted(f, u * 5, v * 4, 0, 4, RUNE, WALL, BIND, PEARL)
        f.wreath(0, -1, 0, 5, BIND)
        f.pin("duel", 0, 0, 0, ROSE)


def inlet(f):
    # A deep, screened void. Wall the cut before clearing the interior.
    for t in range(3, 25):
        for off in range(-5, 6):
            x, z = t, -t + off
            if x > 13 and z > -10 or x < 11 and z < -13:
                continue
            if x > 22 or z < -23:
                continue
            y = 2 + round((t - 3) * 0.32)
            if abs(off) == 5:
                f.post(x, -2, z, 13, WALL)
                continue
            f.post(x, -2, z, -1, "blue_terracotta")
            f.fill(x, 0, z, x, 12, z, "air")
            f.set(x, 13, z, WHITE if off % 3 else OCHRE)
            f.set(x, 0, z, "blue_stained_glass")
            if t in (7, 17, 21) and off == 1:
                f.post(x, 0, z, y, POST)
                f.set(x, y, z, OCHRE)
    # Two high glazed overlooks use the same axis, but neither can be used as a skip.
    for t in (8, 9, 10, 11, 13, 14, 15, 16):
        for off in range(-3, 4):
            x, z = t, -t + off
            if t < 12 and z < -11 or t > 12 and z > -15:
                continue
            if t < 12:
                f.post(x, -2, z, -1, WALL)
                f.post(x, 0, z, 10, "glass")
            else:
                f.post(x, -2, z, 5, STONE)
                f.post(x, 6, z, 12, "glass")
    f.fill(17, 7, -19, 17, 14, -19, POST)
    for u in range(1, 6):
        h = 14 - u // 3
        f.fill(17 + u, h - 2, -19, 17 + u, h, -19, "red_wool")
    for t in range(4, 9):
        for off in range(-1, 2):
            f.clear(t, 0, -t + off, 8)
            f.set(t, -1, -t + off, WALL)
        f.set(t, -1, -t, BIND)
    f.set(8, 1, -8, "glass")
    f.set(8, 0, -8, WHITE)
    f.pin("observation", 7, 0, -7, OCHRE)


def design(a):
    f, g, h = [a.room(i) for i in range(3)]
    a.site["hint"] = (
        "在城墙剖面里向上攻略。东北的红色军旗标出领主所在。先过东门，再上侧楼，转北走吊桥。"
    )
    a.story(
        0,
        "吊闸前庭",
        "站到西标引开先锋，再靠近一头尸壳。东北玻璃窗能望见高处的军旗。清场后往东穿过门洞。",
    )
    a.story(1, "旗楼内垣", "东墙和南墙相连，可上楼掩护同伴。清完向北过桥，继续上行。")
    a.story(
        2, "红旗下的校场", "柱脚后留好侧移空间。躲过领主试刀再靠近，别被逼到北墙下。"
    )
    for i, r in enumerate((f, g, h)):
        bay(r, i)
    inlet(f)
    link(
        a,
        f.pos(6, 0, 0),
        g.pos(-7, 0, 0),
        floor=WALL,
        wall=RUNE,
        line=BIND,
        trim=POST,
        light=OCHRE,
        ceiling=6,
        stairs="sandstone_stairs",
    )
    link(
        a,
        g.pos(0, 0, -7),
        h.pos(0, 0, 7),
        floor=WOOD,
        wall=WALL,
        line=BIND,
        trim=POST,
        light=OCHRE,
        ceiling=6,
        stairs="spruce_stairs",
    )
    # Cable hangers between the towers, with a glass light well beneath the planks.
    for t in range(10, 17):
        y = round((t - 7) / 3)
        for side in (-1, 1):
            g.post(3 * side, y + 1, -t, y + 4, AIRGLASS if t % 3 else "chain")
            g.set(side, y - 1, -t, "glass")
            g.set(side, y - 2, -t, "light_blue_stained_glass")
            if t % 3 == 0:
                g.set(side, y - 3, -t, LAMP)
    a.path("引敌路", "bait", f.pos(), "observation")
    a.path("吊闸东阶", f.pos(), g.pos())
    a.path("侧楼马道", g.pos(), "lookout", "parapet", g.pos())
    a.path("军旗吊桥", g.pos(), h.pos(), "duel")


AIRGLASS = "glass"
