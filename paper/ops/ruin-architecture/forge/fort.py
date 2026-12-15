"""A short breach. Both levels of the defile look into the same firing gallery."""

from .routes import FIRE, OCHRE, TUFF, VERDANT, link

SHEET = ("polished_tuff", "tuff_bricks", "tuff", "smooth_stone")
STRIP = "yellow_terracotta"
GRATE = "waxed_exposed_copper_grate"
REBAR = "chiseled_tuff_bricks"


def magazine(f, final):
    f.fill(-10, -3, -10, 10, 7, 10, TUFF)
    f.fill(-9, 0, -9, 9, 5, 9, "air")
    for x in range(-9, 10):
        for z in range(-9, 10):
            f.set(x, -1, z, STRIP if (x + z) % 2 == 1 and abs(z) == 6 else SHEET)
            if abs(x) == 6:
                f.set(x, -1, z, "iron_block")
            if z % 4 == 0:
                f.set(x, 5, z, REBAR)
                if x % 4 == 0:
                    f.set(x, 5, z, OCHRE)
    for s in (-1, 1):
        f.fill(s * 3, 0, -4, s * 5, 2, -4, REBAR)
        f.set(s * 4, 1, -4, "air")
        f.fill(s * 3, 0, 4, s * 4, 1, 5, "green_terracotta")
        f.set(s * 4, 2, 5, "hay_block")
        for z in (-6, -2, 2, 6):
            f.post(s * 9, 0, z, 5, "iron_block")
            f.set(s * 9, 3, z, FIRE)
    if final:
        f.platform(-7, 2, -9, 7, -6, REBAR, 3)
        for x in range(-6, 7):
            if abs(x) > 2:
                f.set(x, 1, -5, REBAR)
                f.set(x, 0, -5, REBAR)
                continue
            f.set(x, 0, -4, "tuff_brick_stairs:facing=north")
            f.set(x, 0, -5, SHEET)
            f.set(x, 1, -5, "tuff_brick_stairs:facing=north")
        f.fill(-2, 2, -9, 2, 4, -9, "black_concrete")
        for i, j in ((0, 0), (1, 0), (-1, 0), (0, 1)):
            f.set(i, 3 + j, -9, "redstone_block")
        f.pin("commandPost", 0, 2, -7, OCHRE)
    else:
        for i in (-5, 5):
            f.fill(i - 1, 0, -8, i + 1, 2, -7, TUFF)
            f.fill(i - 1, 1, -8, i + 1, 1, -7, "air")
            f.set(i, 3, -7, FIRE)
        f.pin("slit", 4, 0, 0, STRIP)


def design(a):
    a.site["hint"] = (
        "短线突入地下堡垒。沿黄线冲过正面闸口，或走东侧低沟从射孔后方接近指挥台。"
    )
    a.story(
        0,
        "交叉射孔",
        "先压到东侧黄标，再击倒掠夺者。北面主闸或东侧铜栅沟都能通向指挥室。",
    )
    a.story(1, "指挥台", "进入北侧掩体。先拆远程，再从中阶冲上指挥台，躲开近卫的扫击。")
    f, g = a.room(0), a.room(1)
    magazine(f, False)
    magazine(g, True)
    link(
        a,
        f.pos(0, 0, -6),
        g.pos(0, 0, 6),
        floor=SHEET,
        wall=REBAR,
        line=STRIP,
        trim="iron_block",
        step=4,
        light=OCHRE,
        radius=2,
        ceiling=4,
        stairs="tuff_brick_stairs",
    )
    link(
        a,
        f.pos(6, 0, -2),
        g.pos(6, 0, 4),
        floor=SKIRT,
        wall=SHEET,
        line=GRATE,
        trim=REBAR,
        light=VERDANT,
        radius=1,
        ceiling=3,
        step=3,
        stairs="polished_tuff_stairs",
    )
    # The maintenance trough dips below the shutter midway, then rises behind the guard.
    for i in range(3, 19):
        y = round(-3 * (i - 2) / 18) - min(2, i - 3, 18 - i)
        f.platform(5, y, -i, 7, -i, SKIRT, 3)
        f.fill(5, y + 3, -i, 7, y + 4, -i, REBAR)
        f.set(6, y - 1, -i, VERDANT if i % 3 == 0 else GRATE)
        for x in (4, 8):
            f.post(x, y - 2, -i, y + 4, SHEET)
            if i % 4 == 1:
                f.set(x, y + 1, -i, GRATE)
    f.fill(5, 0, -2, 7, 2, -2, "air")
    g.fill(5, 0, 4, 7, 2, 4, "air")
    f.fill(-2, 4, -6, 2, 4, -6, "iron_block")
    for i in (-2, 0, 2):
        f.set(i, 3, -6, STRIP)
    a.path("正闸", f.pos(), f.pos(0, -2, -12), g.pos(), "commandPost")
    a.path(
        "排风沟",
        f.pos(),
        "slit",
        f.pos(6, 0, -2),
        f.pos(6, -4, -12),
        g.pos(6, 0, 4),
        g.pos(),
    )


SKIRT = "polished_tuff"
