"""Rain forest collapsed into a lightwell. The canopy and the inverted idol are visible from below."""

from itertools import product

from .model import SPOKES, salt, span
from .routes import FIRE, GOLD, JADE, MOSS, VERDANT, link

VINE = ("mangrove_roots", "jungle_wood", "jungle_wood", "stripped_jungle_wood")
STONEFACE = (
    "mossy_stone_bricks",
    "chiseled_stone_bricks",
    "tuff_bricks",
    "mossy_stone_bricks",
)
LEAF = (
    "azalea_leaves:persistent=true",
    "flowering_azalea_leaves:persistent=true",
    "jungle_leaves:persistent=true",
)
GEM = "lime_stained_glass"
EYELID = "dark_prismarine"
AMULET = "emerald_block"
ROOT = "stripped_jungle_wood"


def canopy(f, index):
    for x, z in product(span(-11, 11), repeat=2):
        i, j = abs(x), abs(z)
        edge = max(i, j, i + j - 5)
        if edge > 10:
            continue
        high = 10 - max(0, edge - 6) + index
        f.post(x, -4, z, high + 1, STONEFACE)
        if edge == 10:
            if (i + j) % 3 == 1:
                f.post(x, 1, z, 4, LEAF)
            continue
        f.clear(x, 0, z, high)
        f.set(x, -1, z, MOSS if edge % 3 else STONEFACE)
        if edge >= 7 or salt(x, index, z, 6) == 0:
            k = 2 + salt(x, index, z, 3)
            f.post(x, high - k, z, high - 1, LEAF if (i * j) % 3 else VINE)
            if (i + j) % 3 == 0:
                f.set(x, high - k, z, FIRE)
        if i < 2 or j < 2:
            f.set(x, -1, z, JADE if (x - z) % 4 else VERDANT)
    for u, v in SPOKES:
        for y in span(0, 7):
            x, z = u * (4 + y // 4), v * (4 + y // 4)
            f.fill(x - u, y, z - v, x, y, z, ROOT)
        f.fill(6 * u, 0, 4 * v, 5 * u, 1, 4 * v, VINE)
        f.set(u * 4, 2, v * 4, VERDANT)
        for i in span(0, 5):
            f.fill(u * (5 - i), 7, 5 * v, u * (5 - i), 8, 5 * v, LEAF)
            f.fill(5 * u, 7, (5 - i) * v, 5 * u, 8, (5 - i) * v, LEAF)


def cenote(a, f):
    d = f.loc(-5, 0, 0)
    a.protect(*d.pos(-5, 4, -5), *d.pos(5, 60, 5))
    for x, z in product(span(-4, 4), repeat=2):
        r = max(abs(x), abs(z), abs(x) + abs(z) - 2)
        if r >= 5:
            continue
        for y in range(5, 54):
            if r == 4:
                k = (x + z + y // 7) % 5
                m = STONEFACE if k == 1 else VINE if k == 2 else MOSS
                if y % 10 == 1:
                    m = VERDANT
            elif y == 53 or y == 6:
                m = "glass"
            elif r == 3 and salt(x, 0, z, 3) == 0:
                m = LEAF if y % 7 <= 4 else ROOT
            else:
                m = "air"
            d.set(x, y, z, m)
        if r == 4:
            d.set(x, 54, z, LEAF)
        else:
            d.clear(x, 54, z, 4)
    # Glass below at the watch point. No drop or open path into a running encounter.
    t = a.local(a.site["approach"]["entry"])
    a.protect(*t.pos(3, -9, -7), *t.pos(17, 7, 3))
    for i in range(4, 15):
        y = max(-4, 4 - i)
        t.fill(i, -8, -2, i, y - 1, 2, STONEFACE)
        t.fill(i, y, -2, i, y + 4, 2, "air")
        for side in (-1, 1):
            t.post(i, -8, 3 * side, y, MOSS)
            if i % 4 == 0:
                t.set(i, y + 1, side * 3, VERDANT)
        if i in range(5, 9):
            t.set(i, y, 0, "mossy_stone_brick_stairs:facing=west")
    for i in range(1, 5):
        if i < 3:
            t.fill(11, -5, -i, 13, -5, -i, JADE)
        t.fill(11, -4, -i, 13, -1, -i, "air")
    d.set(0, 53, 0, "glass")
    d.mark("sunroof", 0, 54, 0)
    f.mark("wellBase", -5, 0, 0)
    a.path("树冠天井", t.pos(), t.pos(12, -4, 0), "sunroof")


def idol(f):
    for x in range(-4, 5):
        d = abs(x)
        high = 6 - d // 2
        f.post(x, high, 0, 10, MOSS)
        f.post(x, high, 1, 9, STONEFACE)
        f.set(x, high, 1, EYELID)
        if d in (1, 2):
            f.set(x, 7, 1, VERDANT)
        if d in (3, 4):
            f.post(x, high, 1, 6, JADE)
        if d == 0:
            f.post(0, 4, 1, 8, GOLD)
    for side in (-1, 1):
        f.post(4 * side, 4, 1, 11, VINE)
        f.set(4 * side, 4, 1, AMULET)
        f.fill(2 * side, 0, 1, 3 * side, 1, 2, EYELID)
        f.set(2 * side, 2, 1, VERDANT)


def design(a):
    f, g, h = [a.room(i) for i in range(3)]
    a.site["hint"] = (
        "集结处东侧石阶通到天井，回到南侧石钮入场。先向西登树冠，接着向北下到倒悬神像。"
    )
    a.story(0, "落阳天井", "先打蜘蛛，后打沼骸。躲到粗根后，循青玉向西登台。")
    a.story(
        1,
        "蛇阶·林冠祭坛",
        "射手守着南北祭台。金色图腾在南，青色图腾在北。清场后走北阶。",
    )
    a.story(2, "倒悬神像", "黑色眼睑下有一条通路。保持移动，看到祭仪师扎根就集中反击。")
    for i, r in enumerate((f, g, h)):
        canopy(r, i)
    cenote(a, f)
    for u in (-1, 1):
        g.platform(-6, 2, u * 5, 6, u * 7, JADE, 4)
        g.fill(-6, 0, u * 5, 6, 0, u * 7, MOSS)
        for x in (-5, 5):
            for y in (0, 1):
                g.set(x, y - 1, u * (3 + y), STONEFACE)
                g.set(
                    x,
                    y,
                    u * (3 + y),
                    "prismarine_brick_stairs:facing="
                    + ("south" if u == 1 else "north"),
                )
            g.post(x, 2, u * 7, 4, EYELID)
            g.set(x, 4, u * 7, GOLD if u == 1 else AMULET)
        g.pin("totem" + str(u), -5, 2, u * 6, VERDANT)
    h.wreath(0, -1, 0, 5, EYELID)
    idol(h.loc(0, 0, -2))
    for x in (-6, 6):
        h.pin("idolWing" + str(x), x, 0, 0, VERDANT)
    rail = {
        "floor": JADE,
        "wall": MOSS,
        "line": EYELID,
        "trim": ROOT,
        "light": VERDANT,
        "stairs": "mossy_stone_brick_stairs",
        "ceiling": 5,
    }
    link(a, f.pos(-7, 0, 0), g.pos(7, 0, 0), **rail)
    link(a, g.pos(0, 0, -4), h.pos(0, 0, 7), **rail)
    a.path("青玉长阶", f.pos(), "wellBase", g.pos(), h.pos())
    a.path("林冠祭台", g.pos(), "totem1", "totem-1", g.pos())
    a.path("双翼", h.pos(), "idolWing-6", "idolWing6")
