"""This is a real, inhabited structure. Choreograph the original paths without touching a block."""

from .model import require


def design(a):
    f, g = a.room(0), a.room(1)
    require(
        f.pos() == (-1645, 65, -2547) and g.pos() == (-1635, 65, -2543),
        "forest survey changed",
    )
    a.site["hint"] = (
        "林间短突袭。林缘哨位西侧低一格处按石钮开场，先借树干截哨，再沿树干向东南进内营。"
    )
    a.story(
        0, "南哨·穿过鹿砦", "绕到东面三格外潜行，再回哨位中心。用树干隔开两名弩哨。"
    )
    a.story(
        1,
        "火堆下的密令",
        "绕过倒木到东南营火。近卫负责射击，趁执斧头目收招时绕到背面。",
    )
    # All points are on accessible grass. Separate the two sets despite overlapping radii.
    for r, positions in zip(
        a.rooms,
        (
            [
                (-1641, -2550),
                (-1641, -2546),
                (-1643, -2544),
                (-1649, -2542),
                (-1650, -2541),
                (-1648, -2541),
                (-1642, -2545),
                (-1641, -2548),
            ],
            [
                (-1635, -2547),
                (-1630, -2541),
                (-1635, -2539),
                (-1638, -2542),
                (-1639, -2543),
                (-1634, -2539),
                (-1637, -2538),
                (-1630, -2540),
            ],
        ),
    ):
        r["spawn-points"] = [[x, 65, z] for x, z in positions]
    f.mark("flagFlank", 4, 0, 1)
    f.mark("trailhead", 0, 0, 7)
    a.path("林口穿行", "trailhead", f.pos(), "flagFlank", g.pos())
    require(not a.cells, "inhabited camp must stay untouched")
