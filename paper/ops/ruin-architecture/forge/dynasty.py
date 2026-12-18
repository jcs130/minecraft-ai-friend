"""Twin descending processions. Default and escort take the east gate, seal takes the north."""

from copy import deepcopy
from itertools import product

from .model import CARDINAL, SPOKES, require, salt, span
from .routes import DIRS, GOLD, LAMP, OCHRE, REED, TARNISH, fluted, link

SUN = "yellow_terracotta"
INK = "blue_terracotta"
WRAP = "orange_terracotta"
GLAZE = "cyan_glazed_terracotta"
BAND = "light_blue_terracotta"
CROWN = "chiseled_sandstone"
WATER_GLASS = "cyan_stained_glass"


def dais(f):
    # Mooring stage, four dry exit steps and four water-level landings.
    for x, z in product(span(-11, 11), repeat=2):
        d = max(abs(x), abs(z))
        if abs(x) + abs(z) > 15 or d > 9:
            continue
        if d == 9 and x != 9 and z != -9:
            f.set(x, -2, z, REED)
            f.clear(x, 0, z)
            continue
        f.post(x, -2, z, -1, REED)
        if d in (5, 8):
            f.set(x, -1, z, BAND if d == 5 else CROWN)
        if x == 0 or z == 0:
            f.set(x, -1, z, GOLD if d in (3, 6) else INK)
        if abs(x) == abs(z) and d < 5:
            f.set(x, -1, z, OCHRE)
    # Stone gateway profiles are narrow on the north and double-span on the east.
    for turn in (2, 3):
        gate = f.loc(turn=turn)
        gate.arch(0, 0, 6, 7, 4, REED, CROWN, GOLD)
        gate.fill(-4, 7, 5, 4, 7, 7, INK)
        gate.fill(-5, 8, 5, 5, 8, 7, REED)
        gate.fill(-1, 7, 5, 1, 7, 5, LAMP if turn == 3 else OCHRE)
        for i in (-1, 1):
            gate.post(i * 5, 0, 6, 6, CROWN)
            gate.set(i * 5, 5, 5, BAND if turn == 3 else SUN)
            gate.set(i * 5, 7, 6, GOLD)
    for turn in (0, 1):
        side = f.loc(turn=turn)
        for d in (-1, 1):
            side.post(d * 4, -3, 8, 5, REED)
            side.set(d * 4, 4, 8, INK)
            side.set(d * 4, 6, 8, OCHRE)
            side.set(d * 4, 7, 8, GOLD)
            side.set(d * 4, 8, 8, "cut_sandstone_slab")
            side.set(d * 3, -2, 9, LAMP)
            side.set(d * 3, -2, 10, REED)
            side.set(d * 3, -2, 11, REED)
            side.set(d * 3, -1, 9, "sandstone_stairs:facing=" + DIRS[(turn + 3) % 4])
        side.fill(-2, -1, 8, 2, -1, 8, "smooth_sandstone")
    # Weathered remains of the old, above-water procession. They bear no active combat rooms.
    for x, z, sg in ((14, -10, 1), (26, 6, -1)):
        ruin = f.loc(x, 0, z)
        for dx, dz in SPOKES:
            height = 3 + salt(dx, sg, dz, 6)
            ruin.post(dx * 4, -3, dz * 4, height, REED)
            ruin.set(dx * 4, height - 1, dz * 4, INK)
            ruin.set(dx * 4, height, dz * 4, CROWN)
            ruin.post(dx * 3, -1, dz * 4, 0, REED)
        ruin.wreath(0, -1, 0, 3, TARNISH)
        ruin.set(0, 0, 0, OCHRE)
        ruin.fill(0, 1, -1, 0, 2, 1, CROWN)
    f.pin("ferryGate", 5, 0, 0, LAMP)
    f.pin("sealGate", 0, 0, -5, OCHRE)


def chamber(f, kind):
    # Stepped corbel vault with a jacketed skylight. Coursing runs from lapis to sandstone.
    for x, z in product(span(-12, 12), repeat=2):
        d = max(abs(x), abs(z))
        dist = abs(x) + abs(z)
        if d == 12 or dist >= 19:
            f.post(x, -3, z, 8, REED)
            continue
        y = 0
        if kind == "escort":
            if abs(z) >= 6 and abs(x) <= 8:
                y = 1 + int(abs(z) >= 8)
            if abs(z) in (3, 4) and abs(x) > 2 and abs(x) < 7:
                y = -1
        if kind == "seal":
            if abs(x) >= 6 and abs(z) <= 8:
                y = 1 + int(abs(x) >= 8)
            if z >= 5 and abs(x) <= 5:
                y = 1
        if kind == "sun":
            if d > 6 and dist <= 13:
                y = min(2, d - 6)
            if abs(x) <= 2 or abs(z) <= 2:
                y = 0
        high = 9 - max(0, d - 6)
        f.post(x, -4, z, y - 1, REED if abs(x) != abs(z) else CROWN)
        f.clear(x, y, z, high - y)
        f.post(x, high, z, 10, REED if high % 2 else CROWN)
        if d in (4, 9):
            f.set(x, y - 1, z, BAND if kind == "escort" else WRAP)
        if d == 11 or dist == 18:
            f.post(x, -1, z, high, INK if (x + z) % 3 == 0 else REED)
            f.set(x, 2, z, OCHRE if (x + z) % 5 == 2 else CROWN)
        if d == 6:
            f.set(x, high, z, INK)
        if 1 < d <= 4 and (abs(x) == 2 or abs(z) == 2):
            f.set(x, high, z, WATER_GLASS)
            f.set(x, high + 1, z, "blue_stained_glass")
            f.set(x, high + 2, z, LAMP)
    for dx, dz in SPOKES:
        fluted(f, dx * 6, dz * 5, 0, 9, CROWN, "cut_sandstone", GOLD, OCHRE)
        f.fill(dx * 6, 1, dz * 5, dx * 6, 2, dz * 5, TARNISH)
        for i in range(3):
            f.set(dx * (6 - i), 7 + i, dz * 5, CROWN)
    # Each room has a different sight line.
    if kind == "escort":
        for sign in (-1, 1):
            # Low bridle and two lantern barges amid reflective glass.
            for z in (-4, -3, 3, 4):
                f.fill(sign * 3, -2, z, sign * 6, -2, z, LAMP)
                f.fill(sign * 3, -1, z, sign * 6, -1, z, WATER_GLASS)
            f.fill(-2, 0, sign * 4, 2, 0, sign * 4, "dark_oak_planks")
            f.fill(-1, 1, sign * 4, 1, 1, sign * 4, CROWN)
            f.set(0, 2, sign * 4, GOLD)
            f.set(0, 3, sign * 4, LAMP)
            f.set(0, 4, sign * 4, "blue_stained_glass")
            f.pin("ferryLock" + str(sign), sign * 4, 0, 0, LAMP)
            f.fill(sign * 9, 2, -3, sign * 9, 3, 3, "cyan_stained_glass")
            f.fill(sign * 10, 2, -3, sign * 10, 3, 3, "blue_concrete")
        f.fill(-2, -1, 0, 2, -1, 0, INK)
        f.set(0, -1, 0, OCHRE)
    elif kind == "seal":
        for side in (-1, 1):
            u = f.loc(8 * side, 2, 0, side)
            for i in range(-6, 7):
                c = salt(i, 1, side, 3)
                for j in range(5):
                    u.set(
                        i,
                        j,
                        1,
                        (INK, SUN, "terracotta", GOLD, LAMP)[
                            (i * side + 2 * j + c) % 5
                        ],
                    )
            for i in (-5, -1, 3):
                f.fill(4 * side, 0, i, 4 * side, 1, i + 1, CROWN)
                f.set(4 * side, 2, i, WRAP)
        f.wreath(0, -1, 0, 3, WRAP)
        f.fill(-1, -1, -4, 1, -1, -4, "cut_red_sandstone")
        f.pin("northSeal", 0, 0, -4, OCHRE)
        f.set(0, -1, 0, GOLD)
    else:
        for dx, dz in SPOKES:
            for n in range(1, 7):
                f.set(dx * n, -1, dz * n, WRAP if n % 2 else SUN)
            f.fill(dx * 3, 0, dz * 6, dx * 4, 1, dz * 6, CROWN)
            f.fill(dx * 3, 2, dz * 6, dx * 4, 2, dz * 6, "red_sandstone")
            f.set(dx * 3, 3, dz * 6, OCHRE)
        # Hanging sundial and dark spokes below an illuminated oculus.
        for y, r in ((6, 2), (7, 3), (8, 4)):
            f.wreath(0, y, 0, r, INK if y == 7 else GOLD)
        f.wreath(0, -1, 0, 5, GOLD)
        f.post(0, 5, 0, 9, "cut_copper")
        f.set(0, 4, 0, OCHRE)
        for i in (-1, 1):
            f.pin("niche" + str(i), 5 * i, 0, 0, LAMP)
        f.set(0, -1, 0, INK)


def design(a):
    require(a.entry() == (-259, 63, 386), "dynasty survey")
    a.rooms[1]["center"] = [-225, 50, 386]
    a.rooms[2]["center"] = [-225, 37, 352]
    a.site["hint"] = (
        "镜湖码头投票。护送沿东门蓝灯，封印沿北门金灯。两路各下两段长阶，在水下日晷会合。"
    )
    a.story(
        0,
        "镜湖·双门祭台",
        "先投票。东门蓝灯护送，北门金灯封印。平票或未投从东门走。落水从南岸或西岸灯阶返回。",
    )
    a.story(
        1,
        "灯舟·双闸水廊",
        "蓝灯照亮两艘灯舟。桥心正东和正西各四格有水闸。清场后往北下到日晷。",
    )
    a.story(
        2,
        "沙冕·水下棺室",
        "头上的日晷会照亮地面斜线，避开琥珀色斜十字，两侧蓝灯为掩护区。",
    )
    seal = deepcopy(a.rooms[1])
    seal.update(
        {
            "center": [-259, 50, 352],
            "name": "封印·王令壁廊",
            "hint": "先击倒骷髅信使，再去北面四格金灯处潜行验印。清场后沿金阶向东。",
        }
    )
    seal["mobs"] = [
        {"type": "SKELETON", "count": 1, "health": 33, "name": "骷髅信使"},
        {"type": "HUSK", "count": 2, "health": 36, "name": "伪令石俑"},
        {"type": "STRAY", "count": 1, "health": 30, "name": "冷泉弓手"},
    ]
    a.spares.append(seal)
    a.site["seal-room"] = [seal]
    first, escort, final = [a.room(i) for i in range(3)]
    north = a.local(seal["center"])
    dais(first)
    chamber(escort, "escort")
    chamber(north, "seal")
    chamber(final, "sun")
    for i, (f, g, k) in enumerate(
        ((first, escort, 0), (escort, final, 3), (first, north, 3), (north, final, 0))
    ):
        u, v = CARDINAL[k]
        light = LAMP if i < 2 else OCHRE
        level = 2 if i in (0, 2) else 1
        points = [f.pos(7 * u, 0, 7 * v), g.pos(-7 * u, 0, -7 * v)]
        link(
            a,
            *points,
            floor=REED,
            wall=REED,
            line=INK if i < 2 else WRAP,
            trim=CROWN,
            light=light,
            window=True,
            stairs="sandstone_stairs",
            ceiling=4,
            step=5,
            level_ends=level,
        )
        mid = f.pos(17 * u, -6, 17 * v)
        a.path(
            "灯舟道" if i < 2 else "壁画道", f.pos(), points[0], mid, points[1], g.pos()
        )
    a.path("水闸双向", escort.pos(), "ferryLock-1", "ferryLock1")
    a.path("验印路线", north.pos(), "northSeal")
    a.path("王棺掩体", final.pos(), "niche-1", "niche1")
    a.path("南岸水梯", first.pos(), first.pos(3, 0, 8), first.pos(3, -1, 9))
    a.path("西岸水梯", first.pos(), first.pos(-8, 0, 3), first.pos(-9, -1, 3))
