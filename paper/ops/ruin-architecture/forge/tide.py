"""A dry route through a real reservoir. Lock gauges, high and low galleries, radial spillways."""

from itertools import product

from .model import SPOKES, span
from .routes import JADE, LAMP, link

SEA = ("prismarine", "prismarine_bricks", "prismarine_bricks", "dark_prismarine")
BRACE = "waxed_oxidized_cut_copper"
TOP = "waxed_weathered_chiseled_copper"
BLACK = "dark_prismarine"
GLASS = "cyan_stained_glass"
WHITE = "white_concrete"


def lock(f, i):
    # Radial stepped pressure chambers. The reservoir is fully enclosed, even on a restart.
    for x, z in product(span(-11, 11), repeat=2):
        edge = max(abs(x), abs(z), abs(x) + abs(z) - (5 if i != 1 else 7))
        if edge > 11:
            continue
        top = 11 - max(0, edge - 4)
        f.post(x, -4, z, top + 2, SEA)
        if edge >= 10:
            continue
        f.post(x, -3, z, -2, "water")
        f.set(x, -1, z, GLASS if edge % 4 else BLACK)
        f.clear(x, 0, z, top)
        if x == 0 or z == 0:
            f.set(x, -1, z, LAMP if (x + z) % 4 == 0 else JADE)
        if edge == 9:
            f.post(x, 0, z, top, BRACE)
            if x * z and (x + z) % 4 != 0:
                f.post(x, 1, z, top - 2, "blue_stained_glass")
            else:
                f.set(x, 3, z, LAMP)
        if edge == 6:
            f.set(x, top, z, LAMP)
        if edge == 7:
            f.set(x, top, z, BRACE)
    for x in range(-2, 3):
        for z in range(-2, 3):
            f.set(x, 11, z, GLASS)
            f.set(x, 12, z, LAMP if x * x + z * z == 5 else "water")
    for u, v in SPOKES:
        x, z = u * 5, v * 5
        f.post(x, 0, z, 7, BRACE)
        f.set(x, 7, z, LAMP)
        f.set(x, 1, z, TOP)
        f.set(x, 5, z, TOP)
        for y in span(0, 5):
            f.set(
                x - u,
                y,
                z,
                "light_blue_concrete" if y < i * 2 + 1 else "gray_terracotta",
            )
            if y % 2 == 0:
                f.set(x, y, z - v, WHITE)


def wheel(f):
    for x, y in product(span(-3, 3), repeat=2):
        if 5 < x * x + y * y <= 12:
            f.set(x, y + 3, 0, BRACE)
        elif (x == y or x == -y) and abs(x) < 3:
            f.set(x, y + 3, 0, BLACK)
    f.set(0, 3, 0, LAMP)
    for x in (-2, 2):
        f.post(x, 0, 0, 1, BLACK)
        f.set(x, 1, 1, TOP)


def design(a):
    f, g, h = [a.room(i) for i in range(3)]
    a.site["hint"] = (
        "沿水尺逐级下潜。玻璃地板保持干燥，东侧潮门之间可走下层祭廊或高位检修桥。"
    )
    a.story(0, "第一水尺·气闸", "在中央两格内连续潜行两拍。清场后循海晶灯向南下潜。")
    a.story(
        1, "调压室·两种水位", "沿北边白线抄近路，或沿南边铜阶上桥。两路都向东通往祭司。"
    )
    a.story(2, "归潮祭厅", "水轮后是掩体。潮甲退去后祭司会加速，绕过水尺再回头反击。")
    for i, r in enumerate((f, g, h)):
        lock(r, i)
    a.protect(*f.pos(-6, 10, -6), *f.pos(6, 13, 6))
    f.wreath(0, -1, 0, 3, BRACE)
    f.pin("airBell", 0, 0, 0, LAMP)
    for u in (-1, 1):
        wheel(f.loc(7 * u, 0, 0, u))
        wheel(g.loc(u * 4, 0, u * 6))
        wheel(h.loc(0, 0, 7 * u))
    for i, j in SPOKES:
        h.pin("radial" + str(i) + str(j), i * 3, 0, j * 6, LAMP)
    rail = {
        "floor": SEA,
        "wall": BLACK,
        "line": GLASS,
        "trim": BRACE,
        "light": LAMP,
        "step": 4,
        "stairs": "prismarine_brick_stairs",
    }
    link(a, f.pos(0, 0, 7), g.pos(0, 0, -7), ceiling=5, window=True, **rail)
    a.path("第一水闸", f.pos(), g.pos())
    for j, level, label in ((-1, -2, "低位祭廊"), (1, 2, "高位检修桥")):
        p = g.pos(7, level, j * 3)
        q = h.pos(-7, level, j * 3)
        link(a, p, q, ceiling=4, radius=1, window=False, **rail)
        for frame, sgn in ((g, 1), (h, -1)):
            for t in range(2, 8):
                y = min(2, max(0, (t - 2) // 2)) * j
                for z in (2, 3, 4):
                    frame.post(t * sgn, -4, z * j, y - 1, BLACK)
                    frame.clear(t * sgn, y, z * j, 4)
                    frame.set(
                        t * sgn,
                        y - 1,
                        z * j,
                        LAMP if t % 3 == 0 else WHITE if j < 0 else BRACE,
                    )
                if t < 7:
                    frame.post(t * sgn, -4, 5 * j, y, BLACK)
                    frame.post(t * sgn, -4, 1 * j, y, BRACE)
            frame.pin(label + str(sgn), sgn * 6, level, 3 * j, LAMP)
        a.path(label, g.pos(), p, q, h.pos())
    # A glazed separator lets the two groups see each other across the gate.
    for i in range(9, 21):
        y = round(-5 * (i - 7) / 15)
        g.fill(i, y - 5, -1, i, y + 8, 1, BLACK)
        g.fill(i, y, -1, i, y + 2, 1, GLASS)
        g.post(i, y, 0, y + 2, "water" if i not in (9, 20) else GLASS)
    a.path("水尺回廊", h.pos(), "radial-1-1", "radial11")
