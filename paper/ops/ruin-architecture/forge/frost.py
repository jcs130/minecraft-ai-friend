"""Broken outer gate above a glacier. Non-melting ice strips leave rough stone for traction."""

from itertools import product

from .model import CARDINAL, SPOKES, salt, span
from .routes import GLACIER, LAMP, PEARL, STONE, fluted, link

RIME = ("packed_ice", "blue_ice", "packed_ice", "light_blue_stained_glass")
DRY = ("chiseled_stone_bricks", "polished_andesite", "andesite", "tuff_bricks")
LINTEL = "chiseled_quartz_block"
GLASS = "light_blue_stained_glass"
SILVER = "iron_block"


def gate(a):
    s = a.local(a.site["approach"]["entry"])
    for side in (-1, 1):
        x0 = side * 7
        for i, k in product(span(-3, 3), repeat=2):
            d = max(abs(i), abs(k))
            if abs(i) + abs(k) > 5:
                continue
            x, z = x0 + i, k - 12
            h = (13 if side < 0 else 8) + salt(x, 4, z, 3)
            s.post(x, -2, z, h, STONE)
            if d == 3 and (not i or not k):
                s.post(x, 3, z, h, RIME)
                if not i:
                    s.set(x, 6, z, LAMP)
            if i == 0 and k == 3:
                s.post(x, 4, z, 6, LINTEL)
                s.set(x, 5, z, PEARL)
            if d == 3 and (i + k) % 2 == 0:
                s.set(x, h + 1, z, DRY)
            s.set(x, h + 2 if d == 3 and (i + k) % 2 == 0 else h + 1, z, "snow_block")
        for i in range(5):
            x = side * (11 + i)
            h = 6 - i
            s.fill(x, -2, -13, x, h, -11, STONE)
            s.set(x, h + 1, -11, "snow_block")
            s.post(x, 1, -11, h - 1, "packed_ice")
    for i in range(4, 18):
        y = min(2, max(0, (i - 3) // 3))
        s.platform(-2, y, -i, 2, -i, DRY, 5)
        s.fill(-2, -2, -i, 2, y - 1, -i, DRY)
        for sign in (-1, 1):
            s.post(sign * 3, -2, -i, y, GLACIER)
            if i % 4 == 0:
                s.set(sign * 3, y + 1, -i, LAMP)
        if i in (5, 8):
            s.set(0, y, -i, "stone_brick_stairs:facing=north")
    for z in (-13, -12, -11):
        s.arch(0, 2, z, 8, 4, STONE, LINTEL, LAMP)
        s.fill(-4, 11, z, 4, 11, z, "snow_block")
    for x in (-3, -2, 0, 3):
        s.post(x, 8 + (x * x) % 3, -10, 11, "blue_ice")
        s.set(x, 11, -11, "packed_ice")
    s.pin("gate", 0, 2, -12, LAMP)
    a.path("地面残门", s.pos(), "gate", s.pos(0, 2, -16))


def hall(f, phase):
    for x, z in product(span(-10, 10), repeat=2):
        i, j = abs(x), abs(z)
        high = 9 if phase != 2 else 11
        if i + j > 16:
            continue
        edge = max(i, j, i + j - 6)
        f.post(x, -3, z, high + 1, GLACIER)
        if edge == 10:
            if (x + z) % 4 == 0:
                f.post(x, 0, z, high, DRY)
            continue
        h = high - max(0, edge - 6)
        f.clear(x, 0, z, h)
        dry = i < 2 or j < 2 or edge == 7 or (phase == 2 and i == j)
        f.set(x, -1, z, DRY if dry else ("packed_ice" if (x - z) % 5 else "blue_ice"))
        if (x + z) % 6 == 0 and edge >= 6:
            f.post(x, h - 1, z, h, LAMP)
        if edge == 8 and salt(x, phase, z, 4) == 0:
            f.post(x, h - 2, z, h, "blue_ice")
        if i == 0 and j % 4 == 0:
            f.set(x, -1, z, PEARL)
    for u, v in SPOKES:
        x, z = u * 4, v * 4
        fluted(f, x, z, 0, 7, DRY, "packed_ice", DRY, LAMP)
        f.post(x + u, 0, z, 3, "blue_ice")
        f.set(x, 1, z - v, SILVER)


def prism(f, x, z):
    for i in range(-2, 3):
        f.post(x + i, 0, z, 5, LINTEL)
        if abs(i) != 2:
            f.post(x + i, 1, z, 4, GLASS)
            f.post(x + i, 1, z + 1, 4, RIME)
    f.set(x, 2, z, LAMP)
    f.set(x, 4, z, SILVER)


def design(a):
    f, g, h = [a.room(i) for i in range(3)]
    a.site["hint"] = (
        "地面北侧是霜落残门。用集结区南钮进入冰窖。沿干石脊向北登楼，在镜廊往东去封冻校场。"
    )
    a.story(
        0,
        "冰窖·折光",
        "在北镜三格外潜行，再踩南镜灯。中轴和两侧深色石脊不打滑。清场往北。",
    )
    a.story(1, "双镜回廊", "西侧楼廊能绕上箭窗，镜面蓝灯之间是横道。压制射手后东行。")
    a.story(2, "霜环校场", "横向离开冲锋线。沿干石十字换边，利用四角冰墩挡住箭雨。")
    gate(a)
    for i, r in enumerate((f, g, h)):
        hall(r, i)
    for q in (-1, 1):
        mirror = f.loc(0, 0, 8 * q, 2 if q < 0 else 0)
        for x in (-5, 5):
            prism(mirror, x, 0)
        f.pin("mirror" + str(q), 0, 0, q * 4, LAMP)
    prism(g, 0, -7)
    for i in (-5, 5):
        prism(g, i, 6)
    g.platform(-8, 2, -5, -6, 5, DRY, 4)
    for u in (-3, 0, 3):
        g.set(-7, 1, u, LAMP)
    for v in (-2, -1, 0, 1, 2):
        g.set(-4, 0, v, "quartz_stairs:facing=west")
        g.set(-5, 0, v, DRY)
        g.set(-5, 1, v, "quartz_stairs:facing=west")
    g.pin("gallery", -7, 2, 0, PEARL)
    h.wreath(0, -1, 0, 6, SILVER)
    for u, v in CARDINAL:
        h.post(8 * u, 0, 8 * v, 5, DRY)
        h.set(8 * u, 5, 8 * v, LAMP)
    for i, j in SPOKES:
        h.pin("safe" + str(i) + str(j), 3 * i, 0, 3 * j, LINTEL)
    for s, t, u, v in ((f, g, 0, -1), (g, h, 1, 0)):
        p = s.pos(u * 7, 0, v * 7)
        q = t.pos(-u * 7, 0, -v * 7)
        link(
            a,
            p,
            q,
            floor=DRY,
            wall=GLACIER,
            line=SILVER,
            trim="packed_ice",
            light=LAMP,
            ceiling=5,
            step=4,
            stairs="quartz_stairs",
            alternate="blue_ice",
        )
        a.path("折光阶", s.pos(), p, q, t.pos())
    a.path("双镜", f.pos(), "mirror-1", "mirror1")
    a.path("楼廊回折", g.pos(), "gallery")
    a.path("冰脊", h.pos(), "safe-1-1", "safe11")
