"""Funeral procession. Narrow chapel, lit lateral ossuaries, and the descending belfry."""

from itertools import product

from .model import SPOKES, span
from .routes import PEARL, STONE, fluted, link

BONE = "bone_block"
NICHE = "chiseled_stone_bricks"
ASH = ("polished_andesite", "stone", "stone_bricks", "andesite")
IVORY = ("bone_block", "calcite", "smooth_quartz")
INLAY = "gray_glazed_terracotta"
DUST = "soul_soil"
DEEP = "deepslate_bricks"


def nave(f, phase):
    for x, z in product(span(-10, 10), repeat=2):
        dx, dz = abs(x), abs(z)
        cap = (8, 6, 11)[phase]
        if phase == 2:
            edge = max(dx, dz, dx + dz - 5)
        elif phase == 1:
            edge = max(dx, dz)
        else:
            edge = max(dx, dz + 1, dx + dz - 6)
        if edge > 10:
            continue
        y = max(0, 7 - dz) if phase == 2 else max(0, 7 - dz // 2)
        high = (
            cap - max(0, (dz - 4) // 2)
            if phase != 2
            else min(cap, 4 + y + 4 - max(0, dx - 3))
        )
        f.post(x, -3, z, -1, STONE)
        f.fill(x, 0, z, x, high + 1, z, STONE if edge == 10 else "air")
        if edge >= 10:
            if dz in (9, 10) and x % 3:
                for h in (1, 4):
                    f.set(x, h, z, BONE)
                    f.set(x, h + 1, z, NICHE)
            continue
        f.set(x, -1, z, DUST if dz == 2 else ASH)
        if dz == 0:
            f.set(x, -1, z, INLAY if x % 4 else PEARL)
        if x % 4 == 0 and phase != 2:
            f.set(x, high - 1, z, BONE)
        f.post(x, high, z, high + 1, DEEP)
        if dz == 1 and x % 6 == 0:
            f.set(x, high, z, PEARL)
    for side in (-1, 1):
        for x in (-6, -3, 0, 3, 6):
            z = side * (8 if phase != 1 else 9)
            if phase == 2:
                continue
            f.post(x, 0, z, 4, NICHE)
            f.light(x, 2, z - side, 2, "soul_lantern")
            f.set(x, 5, z - side, BONE)
            if x < 6:
                for dx in (1, 2):
                    f.set(x + dx, 0, z, DEEP)
                    f.set(x + dx, 1, z, "bone_block:axis=x")
                    f.set(x + dx, 2, z, DUST)
                    f.set(x + dx, 3, z, "bone_block:axis=x")


def tomb(f, x, z, tall=False):
    f.fill(x - 1, 0, z, x + 1, 0, z, DEEP)
    f.set(x, 0, z, BONE)
    f.set(x + 1, 1, z, NICHE)
    if tall:
        f.fill(x - 1, 1, z, x + 1, 1, z, ASH)
        f.set(x + 1, 2, z, BONE)
        f.light(x, 2, z, 0, "soul_lantern")


def arcades(f):
    for side in (-1, 1):
        for x in (-6, -3, 0, 3, 6):
            fluted(f, x, side * 5, 0, 6, NICHE, BONE, DEEP, PEARL)
        for x in (-5, 5):
            tomb(f, x, side * 7)
        # Separate entrances to the side aisles at the west and east.
        f.fill(-2, 0, side * 7, 2, 0, side * 8, ASH)
        f.set(0, 1, side * 8, NICHE)
        f.set(0, 2, side * 8, PEARL if side == -1 else "soul_sand")
        f.pin("burial" + str(side), 0, 1, side * 7, "chiseled_stone_bricks")
        for sign in (-1, 1):
            f.set(
                3 * sign,
                0,
                side * 7,
                "stone_brick_stairs:facing=" + ("east" if sign < 0 else "west"),
            )
    f.fill(-2, 4, 0, 2, 4, 0, "bone_block:axis=x")
    f.light(0, 3, 0, 0, "soul_lantern")
    f.set(0, 3, 0, "soul_lantern:hanging=true")


def belfry(f):
    f.wreath(0, -1, 0, 5, IVORY)
    f.wreath(0, -1, 0, 3, DEEP)
    f.wreath(0, 5, 0, 3, BRONZE)
    f.wreath(0, 6, 0, 2, BRONZE)
    f.fill(-1, 7, -1, 1, 8, 1, BRONZE)
    f.post(0, 9, 0, 11, "chain")
    f.post(0, 5, 0, 6, "chain")
    f.set(0, 4, 0, PEARL)
    for u, v in SPOKES:
        fluted(f, 5 * u, 5 * v, 0, 8, DEEP, BONE, NICHE, PEARL)
        tomb(f, 4 * u, 3 * v, True)
        f.pin("sarcophagus" + str(u) + str(v), 4 * u, 0, 4 * v, PEARL)
    # The crypt ends just before the protected homestead border.
    f.fill(7, 0, -3, 9, 0, 3, DEEP)
    f.fill(8, 1, -3, 9, 1, 3, IVORY)
    f.pin("toll", 8, 2, 0, PEARL)
    for i in range(-2, 3):
        f.set(6, 0, i, "deepslate_brick_stairs:facing=east")
        f.set(7, 1, i, "stone_brick_stairs:facing=east")


BRONZE = "waxed_exposed_cut_copper"


def design(a):
    f, g, h = (a.room(i) for i in range(3))
    a.site["hint"] = (
        "墓道向东下行。循白灯靠近灵台，再退出灰环。经过骨龛侧廊，终点在倒悬青铜钟下。"
    )
    a.story(
        0, "送葬·白烛灵台", "先到白灯两格内，再退至灰环外五格。侧面的石棺能截断射线。"
    )
    a.story(
        1, "南北骨龛", "从两侧回廊接近守灵的射手。北龛有白灯，南龛熄灭，主墓门在东面。"
    )
    a.story(2, "倒钟地穴", "倒钟预警时靠近钟心或躲到石棺后方，别停在中圈。")
    for i, r in enumerate((f, g, h)):
        nave(r, i)
    f.wreath(0, -1, 0, 5, DEEP)
    f.pin("wake", 0, 0, 0, PEARL)
    for u, v in SPOKES:
        tomb(f, u * 4, v * 4, True)
        fluted(f, u * 6, v * 6, 0, 6, DEEP, IVORY, NICHE)
    f.pin("outer", 0, 0, -6, NICHE)
    arcades(g)
    belfry(h)
    for i, (s, t) in enumerate(((f, g), (g, h))):
        p, q = s.pos(7, 0, 0), t.pos(-7, 0, 0)
        link(
            a,
            p,
            q,
            floor=ASH,
            wall=STONE,
            line=INLAY,
            trim=BONE,
            light=PEARL,
            step=3,
            ceiling=5,
            stairs="stone_brick_stairs",
        )
        a.path("送葬长阶", s.pos(), p, q, t.pos())
    a.path("灯盏与灰环", "wake", "outer")
    for side in (-1, 1):
        a.path(
            "北龛" if side < 0 else "南龛",
            g.pos(-6, 0, 0),
            g.pos(-4, 0, 6 * side),
            "burial" + str(side),
            g.pos(4, 0, 6 * side),
            g.pos(6, 0, 0),
        )
    a.path("倒钟掩体", h.pos(), "sarcophagus-1-1", "sarcophagus11", "toll")
