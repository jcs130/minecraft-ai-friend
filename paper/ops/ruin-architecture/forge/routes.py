"""Shared masonry tools. Geometry, floor plans, props and mechanics are authored per site."""

import itertools

from .model import CARDINAL, require, span

STONE = (
    "stone_bricks",
    "stone_bricks",
    "stone_bricks",
    "cracked_stone_bricks",
    "andesite",
)
SHALE = (
    "deepslate_tiles",
    "deepslate_bricks",
    "polished_deepslate",
    "deepslate_bricks",
    "cobbled_deepslate",
)
TUFF = ("polished_tuff", "tuff_bricks", "tuff", "tuff_bricks")
BASALT = (
    "polished_blackstone_bricks",
    "polished_blackstone_bricks",
    "polished_blackstone",
    "cracked_polished_blackstone_bricks",
)
REED = ("cut_sandstone", "smooth_sandstone", "cut_sandstone", "sandstone")
RUST = ("cut_copper", "exposed_cut_copper", "weathered_cut_copper")
TARNISH = (
    "waxed_weathered_cut_copper",
    "waxed_oxidized_cut_copper",
    "waxed_weathered_cut_copper",
)
WOOD = ("spruce_planks", "spruce_planks", "stripped_spruce_wood", "spruce_planks")
JADE = ("prismarine", "prismarine_bricks", "prismarine", "dark_prismarine")
MOSS = (
    "stone_bricks",
    "mossy_stone_bricks",
    "mossy_cobblestone",
    "mossy_stone_bricks",
    "green_terracotta",
)
QUARTZ = ("smooth_quartz", "quartz_bricks", "calcite", "smooth_quartz")
BLUE = (
    "polished_deepslate",
    "blue_terracotta",
    "cyan_terracotta",
    "polished_deepslate",
)
GLACIER = ("packed_ice", "snow_block", "snow_block", "calcite", "diorite")
COAL = ("blackstone", "basalt", "blackstone", "coal_block")
RED = ("nether_bricks", "red_nether_bricks", "nether_bricks", "red_terracotta")
GOLD = "gold_block"
LAMP = "sea_lantern"
FIRE = "shroomlight"
AMBER = "honeycomb_block"
PEARL = "pearlescent_froglight"
OCHRE = "ochre_froglight"
VERDANT = "verdant_froglight"
WOODRAIL = "dark_oak_log"
DIRS = ("east", "south", "west", "north")


def among(fill, edge, x, z, size):
    return edge if max(abs(x), abs(z)) == size else fill


def direction(p, q):
    delta = (q[0] - p[0], q[2] - p[2])
    length = abs(delta[0]) + abs(delta[1])
    require(
        length and 0 in delta and abs(q[1] - p[1]) <= length,
        f"invalid alignment {p}->{q}",
    )
    return CARDINAL.index((delta[0] // length, delta[1] // length)), length


def link(
    scene,
    start,
    end,
    *,
    floor,
    wall,
    line,
    trim,
    light=LAMP,
    radius=2,
    ceiling=5,
    open_air=False,
    stairs=None,
    alternate=None,
    level_ends=0,
    step=5,
    window=False,
):
    """A bidirectional stepped link. No free-floating catwalk or silent edge drop."""
    turn, n = direction(start, end)
    dy = end[1] - start[1]
    require(n - 2 * level_ends >= max(abs(dy), 1), f"not enough length: {start}, {end}")
    axis = scene.local(start, turn - 1)
    h = lambda i: round(dy * max(0, min(1, (i - level_ends) / (n - 2 * level_ends))))
    for i in range(n + 1):
        y = h(i)
        edge = radius + 1
        low = y - 2
        high = y + ceiling
        axis.fill(-radius, low, i, radius, y - 1, i, floor)
        axis.fill(-radius, y, i, radius, high, i, "air")
        level = h(i - 1) > y or h(i + 1) > y
        axis.set(0, y - 1, i, light if i % step == 1 else line)
        for sign in (-1, 1):
            x = sign * edge
            axis.set(x - sign, y - 1, i, trim)
            if open_air:
                axis.post(x, low, i, y, wall)
                axis.post(x, y + 1, i, high, "air")
                if i % step == 1:
                    axis.post(x, y, i, y + 1, trim)
                    axis.set(x, y + 2, i, light)
            else:
                axis.post(x, low, i, high + 1, wall)
                if window and 1 < i < n - 1 and i % step not in (0,):
                    axis.post(x, y + 1, i, high - 2, "cyan_stained_glass")
                    axis.post(x + sign, y + 1, i, high - 2, "water")
                    axis.post(x + 2 * sign, y, i, high - 1, wall)
                    axis.set(x + sign, y, i, trim)
                    axis.set(x + sign, high - 1, i, light if i % step == 1 else trim)
                if i % step == 0 and 0 < i < n:
                    axis.post(x, y - 1, i, high, trim)
                    axis.set(x, y + 2, i, light)
        if not open_air:
            axis.fill(-edge, high, i, edge, high + 1, i, wall)
            if i % step == 0:
                axis.fill(-radius, high, i, radius, high, i, trim)
                axis.set(0, high, i, light)
            elif alternate:
                axis.set(0, high, i, alternate)
        if level and stairs:
            facing = DIRS[turn if h(i + 1) > y else (turn + 2) % 4]
            for x in range(-radius + 1, radius):
                # Outer lanes stay full-block steps for pathfinders.
                axis.set(x, y, i, f"{stairs}:facing={facing}")
    if not open_air and window:
        for sign in (-1, 1):
            x = sign * (radius + 2)
            for i in range(n + 1):
                y = h(i)
                if i <= 1 or i >= n - 1 or i % step == 0:
                    axis.post(x, y - 1, i, y + ceiling, wall)
                else:
                    axis.post(x, y - 1, i, y, wall)
                    axis.post(x, y + ceiling - 1, i, y + ceiling, wall)
    return axis


def corner(scene, at, radius, mat, wall, light=LAMP, *, high=5, open_air=False):
    a = scene.local(at)
    edge = radius + 1
    a.fill(-edge, -2, -edge, edge, -1, edge, mat)
    if not open_air:
        a.fill(-edge, 0, -edge, edge, high + 1, edge, wall)
        a.set(0, high, 0, light)
    a.fill(-radius, 0, -radius, radius, high - 1, radius, "air")
    a.set(0, -1, 0, light)


def path_link(scene, points, **kwargs):
    for at in points[1:-1]:
        corner(
            scene,
            at,
            kwargs.get("radius", 2),
            kwargs["floor"],
            kwargs["wall"],
            kwargs.get("light", LAMP),
            high=kwargs.get("ceiling", 5),
            open_air=kwargs.get("open_air", False),
        )
    for start, end in itertools.pairwise(points):
        link(scene, start, end, **kwargs)
    # Clear elbow lips last; retain both the load-bearing slab and the roof.
    r = kwargs.get("radius", 2)
    for at in points[1:-1]:
        a = scene.local(at)
        a.platform(-r, 0, -r, r, r, kwargs["floor"], 4)
        a.set(0, -1, 0, kwargs.get("light", LAMP))


def tunnel(a, x, y, z, end, radius, wall, deck, trim, glow, height=5):
    """Frame an existing entry. Caller selects a centered and level footprint."""
    a.fill(x - radius - 1, y - 2, z, x + radius + 1, y + height, end, wall)
    a.fill(x - radius, y, z, x + radius, y + height - 1, end, "air")
    a.fill(x - radius, y - 1, z, x + radius, y - 1, end, deck)
    for zz in span(z, end):
        if not (zz - z) % 4:
            for xx in (x - radius - 1, x + radius + 1):
                a.post(xx, y - 1, zz, y + height, trim)
                a.set(xx, y + 2, zz, glow)
            a.fill(x - radius, y + height, zz, x + radius, y + height, zz, trim)


def fluted(f, x, z, base, height, foot, shaft, crown, glow=None):
    f.set(x, base, z, foot)
    f.post(x, base + 1, z, base + height - 1, shaft)
    f.set(x, base + height, z, crown)
    if glow:
        f.set(x, base + height - 1, z, glow)


def stair_band(f, x, y, z, length, width, stairs):
    facing = DIRS[(f.turn + 1) % 4]
    for i in range(length):
        f.fill(
            x, y + i, z + i, x + width - 1, y + i, z + i, stairs + ":facing=" + facing
        )
