"""Iron casting line. Shielded hot channels, a quench table and a chain crane in the forge."""

from itertools import product

from .model import SPOKES, span
from .routes import FIRE, LAMP, OCHRE, RED, SHALE, link

LIP = "polished_blackstone"
BELT = "waxed_exposed_cut_copper"
BEAM = "polished_basalt"
HOT = ("orange_stained_glass", "orange_stained_glass", "red_stained_glass")
SLAG = ("smooth_basalt", "polished_blackstone_bricks", "blackstone")
GUIDE = "orange_terracotta"


def trough(f, x, z, cold=False):
    f.set(x, -3, z, LAMP if cold else FIRE)
    f.set(x, -2, z, "cyan_stained_glass" if cold else HOT)
    f.set(x, -1, z, "light_blue_stained_glass" if cold else HOT)


def shop(f, phase):
    high = (8, 7, 11)[phase]
    f.fill(-10, -4, -10, 10, high + 1, 10, SLAG)
    f.fill(-9, 0, -9, 9, high - 1, 9, "air")
    for i in span(-9, 9):
        if i % 6 == 0:
            f.fill(i, high - 1, -9, i, high - 1, 9, "polished_basalt:axis=z")
        for j in span(-9, 9):
            if i % 5 == 0 and j % 5 == 0:
                f.set(i, high, j, FIRE)
            if j in (-4, 4) and abs(i) > 1:
                trough(f, i, j, phase == 1)
            elif abs(j) in (3, 5) and i % 3 != 0:
                f.set(i, -1, j, BELT)
            elif i % 3 == 0 or j % 3 == 0:
                f.set(i, -1, j, SHALE)
            if i % 5 == 0 and abs(j) == 7:
                f.post(i, high - 4, j, high - 1, "chain")
                f.set(i, high - 5, j, OCHRE)
    for side in (-1, 1):
        for i in (-6, 0, 6):
            x = side * 8
            f.fill(x, 0, i - 1, side * 9, high - 1, i + 1, BEAM)
            for y in (0, 3, 6):
                f.fill(x, y, i - 1, side * 9, y, i + 1, BELT)
            f.post(side * 8, 1, i, 2, FIRE)
        # Furnace mouths with refractory brick surrounds.
        for i in (-4, 4):
            z = side * 9
            f.fill(i - 2, 0, z, i + 2, 5, z, RED)
            f.fill(i - 1, 1, z, i + 1, 3, z, FIRE)
            f.fill(i - 1, 1, z - side, i + 1, 3, z - side, "orange_stained_glass")
            f.fill(i - 2, 0, z - side, i + 2, 0, z - side, LIP)
            f.fill(i - 2, 4, z - side, i + 2, 4, z - side, BELT)


def crane(f):
    for i in (-6, 6):
        for j in (-3, 3):
            f.post(i, 0, j, 10, BEAM)
            f.set(i, 4, j, BELT)
            f.set(i, 2, j, OCHRE)
        f.fill(i, 8, -3, i, 9, 3, "polished_basalt:axis=z")
    f.fill(-6, 9, -1, 6, 9, 1, "polished_basalt:axis=x")
    for i in (-2, 2):
        f.post(i, 6, 0, 8, "chain")
    f.fill(-2, 4, -1, 2, 5, 1, BELT)
    f.fill(-1, 4, -1, 1, 4, 1, FIRE)
    for i, j in product(span(-3, 3), repeat=2):
        if max(abs(i), abs(j)) == 3:
            trough(f, i, j)
    for i, j in SPOKES:
        f.fill(i * 4, 0, j * 4, i * 5, 1, j * 5, SLAG)
        f.set(i * 4, 2, j * 4, "iron_block")
    f.pin("anvil", 0, 0, 0, "chiseled_polished_blackstone")


def design(a):
    f, g, h = [a.room(i) for i in range(3)]
    a.site["hint"] = (
        "铸件沿橙线向西，经过冷却台再向南转。隔热玻璃可走。高炉喷口和吊链下留有转身空间。"
    )
    a.story(0, "熔槽·余烬", "留一只岩浆怪，先消灭烈焰人。隔着熔槽换位，往西下斜道。")
    a.story(
        1,
        "冷却台·两座水阀",
        "蓝色冷却渠南北各有一道水阀。沿西边高台观察上空，回到蓝灯处向南。",
    )
    a.story(
        2, "吊炉·最后一铸", "橙框是吊炉的落点。观察监工抬手，侧移到冷铁堆后再反攻。"
    )
    for i, r in enumerate((f, g, h)):
        shop(r, i)
    for u, v in SPOKES:
        f.fill(4 * u, 0, 3 * v, 5 * u, 2, 3 * v, SLAG)
        f.set(4 * u, 2, 3 * v, BELT)
    for z in (-4, 4):
        g.pin("valve" + str(z), 0, 0, z, LAMP)
        for x in range(-6, 7):
            trough(g, x, z, True)
        g.set(0, -1, z, LAMP)
    g.platform(-7, 2, -5, -5, 5, BELT, 4)
    g.fill(-7, 0, -5, -5, 0, 5, SHALE)
    for z in (-4, 0, 4):
        for i in (-1, 0, 1):
            g.set(-3, 0, z + i, "polished_blackstone_brick_stairs:facing=west")
            g.set(-4, 0, z + i, BELT)
            g.set(-4, 1, z + i, "polished_blackstone_brick_stairs:facing=west")
    g.pin("gantry", -6, 2, 0, OCHRE)
    crane(h)
    for i, (r, t, u, v) in enumerate(((f, g, -1, 0), (g, h, 0, 1))):
        p, q = r.pos(7 * u, 0, 7 * v), t.pos(-7 * u, 0, -7 * v)
        link(
            a,
            p,
            q,
            floor=SLAG,
            wall=RED,
            line=GUIDE,
            trim=BELT,
            light=FIRE if i == 0 else LAMP,
            step=3,
            stairs="polished_blackstone_stairs",
            ceiling=5,
        )
        a.path("铸造带" if i == 0 else "冷却坡", r.pos(), p, q, t.pos())
    a.path("双阀桥", g.pos(), "valve-4", "gantry", "valve4", g.pos())
