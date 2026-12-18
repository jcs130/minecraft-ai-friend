"""A stately home on the ridge. One original vaulted cellar and a house above ground."""

from itertools import pairwise, product

from .model import CARDINAL, SPOKES, require, span
from .routes import DIRS, GOLD, OCHRE, PEARL, SHALE, STONE, direction, fluted, link

BEAM = "dark_oak_log"
FLOOR = ("spruce_planks", "stripped_spruce_wood", "dark_oak_planks", "spruce_planks")
SILL = "dark_oak_planks"
PLASTER = ("white_terracotta", "smooth_sandstone", "white_terracotta")
GLAZING = "orange_stained_glass"
CARPET = "red_wool"
SIGNAL = "red_glazed_terracotta"
VELVET = "purple_wool"


def chandelier(f, x, y, z, drop):
    f.post(x, y + 1, z, y + drop, "chain")
    f.set(x, y, z, GOLD)
    for u, v in CARDINAL:
        f.set(x + u, y, z + v, SILL)
        f.light(x + u, y - 1, z + v, 0, "lantern")
        f.set(x + u, y - 1, z + v, "lantern:hanging=true")


def hall(f, ball):
    # Half-timber framing, a deep slate skirt and stepped cross gables.
    f.fill(-10, -4, -10, 10, 10, 10, "air")
    for x, z in product(span(-10, 10), repeat=2):
        f.footing(x, -5, z, STONE, 18)
        f.post(x, -4, z, -2, STONE)
        f.set(x, -1, z, ("birch_planks" if (x + z) % 2 else SILL) if ball else FLOOR)
        height = 11 + (9 - abs(x)) // 2
        wall = max(abs(x), abs(z)) == 10
        if wall:
            u = z if abs(x) == 10 else x
            f.post(x, 0, z, height, PLASTER)
            if abs(u) % 4 == 2:
                f.post(x, 0, z, height, BEAM)
            elif abs(u) % 4 in (0, 1):
                for y in (1, 6):
                    f.post(x, y, z, y + 2, GLAZING)
                f.set(x, 8, z, "purple_stained_glass")
            for y in (0, 4, 9):
                f.set(x, y, z, SILL)
        elif x % 4 == 0:
            f.set(x, 9, z, "dark_oak_log:axis=z")
            if z % 4 == 0:
                f.set(x, 10, z, PEARL)
        f.set(x, 10, z, SILL)
        f.set(x, height, z, SHALE)
        f.set(x, height + 1, z, "polished_deepslate")
    for x in range(-11, 12):
        height = 11 + (9 - abs(x)) // 2
        for z in (-11, 11):
            f.set(x, height, z, "polished_deepslate")
            if x % 6 == 0:
                f.set(x, height - 1, z, SILL)
                f.set(x, height - 2, z, "lantern:hanging=true")
        if abs(x) == 11:
            f.fill(x, 10, -10, x, 10, 10, SHALE)
    for u, v in SPOKES:
        x, z = 8 * u, 8 * v
        fluted(f, x, z, 0, 9, SILL, BEAM, SILL, PEARL)
        f.fill(x, 11, z, x + u, 16, z + v, "bricks")
        f.fill(x, 17, z, x + u, 17, z + v, SHALE)
    for u in (-1, 1):
        f.fill(-9, 0, 8 * u, 9, 1, 9 * u, "bookshelf")
        for x in (-6, 0, 6):
            f.post(x, 0, 8 * u, 8, BEAM)
            f.set(x, 4, 8 * u, OCHRE)
        for x in (-3, 3):
            f.fill(x - 1, 2, u * 8, x + 1, 5, u * 8, SILL)
            f.fill(x, 3, u * 8, x, 4, u * 8, VELVET if (x * u < 0) else CARPET)
            f.set(x, 5, u * 8, OCHRE)
    if ball:
        f.wreath(0, -1, 0, 6, VELVET)
        f.wreath(0, -1, 0, 3, SIGNAL)
        chandelier(f, 0, 6, 0, 3)
        for x, z in SPOKES:
            fluted(f, x * 5, z * 5, 0, 9, SILL, BEAM, GOLD, PEARL)
            f.pin("shadow" + str(x) + str(z), x * 4, 0, z * 4, PEARL)
        f.platform(-9, 1, -4, -7, 4, "black_wool", 4)
        f.fill(-9, 1, -3, -9, 3, 3, SILL)
        for j in range(-3, 4):
            f.post(-9, 4, j, 6 + abs(j), "light_gray_concrete")
    else:
        for q in (-1, 1):
            chandelier(f, 0, 6, 4 * q, 3)
            f.fill(-5, 0, 4 * q, 5, 0, 4 * q, SILL)
            for i in range(-5, 6):
                if not i % 3:
                    f.set(i, 1, 4 * q, "lantern")
                if i not in (-5, 0, 5):
                    for k in (-1, 1):
                        f.set(
                            i,
                            0,
                            4 * q + k,
                            "dark_oak_stairs:facing="
                            + ("south" if k == 1 else "north"),
                        )
        f.fill(-9, -1, -1, 9, -1, 1, CARPET)
        for i in (-7, 7):
            f.pin("portrait" + str(i), i, 0, -6, PEARL)


def cellar(f):
    f.fill(-9, -3, -10, 9, 8, 10, STONE)
    f.fill(-8, 0, -9, 8, 6, 9, "air")
    for i in range(-8, 9):
        for j in range(-9, 10):
            f.set(i, -1, j, SIGNAL if abs(i) + abs(j) == 3 else FLOOR)
    for z in (-7, -3, 3, 7):
        f.arch(0, 0, z, 6, 6, "bricks", SILL, OCHRE)
    for u, v in SPOKES:
        f.fill(4 * u, 0, 4 * v, 5 * u, 2, 5 * v, "bookshelf")
        f.fill(4 * u, 3, 4 * v, 5 * u, 3, 5 * v, SILL)
        f.set(5 * u, 4, 5 * v, "lantern")
    f.pin("tempo", 0, 0, 0, PEARL)
    chandelier(f, 0, 5, 0, 1)
    for side in (-1, 1):
        for i in range(-7, 8, 2):
            f.post(i, 0, 8 * side, 2, "stripped_spruce_log:axis=z")
            f.set(i, 1, 8 * side, "iron_block")


def stairs(a, f, g):
    landings = [
        f.pos(-7, 0, 0),
        f.pos(-18, 8, 0),
        f.pos(-18, 21, 17),
        f.pos(-29, 28, 17),
        g.pos(-3, 0, 6),
    ]
    for i, (start, end) in enumerate(pairwise(landings)):
        turn, d = direction(start, end)
        total = end[1] - start[1]
        off = d - 2 - total
        require(off >= 0, "steep manor stairs")
        run = a.local(start, turn - 1)
        for k in range(d + 1):
            y = min(total, max(0, k - 1 - off // 2))
            run.fill(-2, y - 3, k, 2, y + 6, k, STONE if i < 2 else SILL)
            run.fill(-1, y, k, 1, y + 4, k, "air")
            run.fill(-1, y - 1, k, 1, y - 1, k, FLOOR)
            if k > 0 and k < d - 1 and y < total and k >= 1 + off // 2:
                run.set(0, y, k, "spruce_stairs:facing=" + DIRS[turn])
            if not k % 3:
                run.set(-2, y + 2, k, OCHRE)
                run.set(2, y + 2, k, PEARL)
        if i:
            run.fill(-1, 0, -1, 1, 4, 1, "air")
            run.fill(-1, -1, -1, 1, -1, 1, SIGNAL)
    a.path("酒窖折梯", f.pos(), *landings, g.pos())


def design(a):
    a.rooms[1]["center"] = [-494, 70, 484]
    a.rooms[2]["center"] = [-518, 73, 484]
    f, g, h = [a.room(i) for i in range(3)]
    a.protect(*h.pos(-12, -13, -12), *g.pos(12, 21, 12))
    a.site["hint"] = (
        "西面双尖顶就是庄园。按石钮从酒窖入场。沿红毯折梯登上宴会厅，在肖像间往西走进舞厅。"
    )
    a.story(
        0,
        "酒窖·舞步练习",
        "在中央白灯两格内潜行、起身、再次潜行。向西上楼，依次转南、西、北到宴厅。",
    )
    a.story(
        1,
        "黄昏长宴",
        "两张长桌之间是红毯。借椅背挡箭，从两端绕过去找女巫。走西边连廊。",
    )
    a.story(
        2, "午夜舞会", "黑白棋盘有两圈舞步标线。盯着影子换位，别站进庄园主的第三拍。"
    )
    cellar(f)
    hall(g, False)
    hall(h, True)
    stairs(a, f, g)
    link(
        a,
        g.pos(-7, 0, 0),
        h.pos(7, 0, 0),
        floor=FLOOR,
        wall=SILL,
        line=CARPET,
        trim=BEAM,
        light=PEARL,
        step=3,
        stairs="dark_oak_stairs",
        ceiling=6,
    )
    a.path("长桌两侧", g.pos(), "portrait7", "portrait-7", g.pos())
    a.path("舞厅连廊", g.pos(), h.pos())
    a.path("舞步", h.pos(), "shadow-11", "shadow1-1")
