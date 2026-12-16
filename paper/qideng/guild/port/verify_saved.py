"""Read only the guild's chunk stamps and block geometry on an offline Paper copy."""
import argparse
import io
from pathlib import Path
import zlib

import nbtlib
from audit import Walk, check
from preflight import read
from survey import World


def west(world, upgraded):
    """Match both complete old and upgraded approaches, never a mixed state."""
    walk = Walk(world)
    def match(x, y, z, want):
        got = world.block(x, y, z)
        if got != want:
            raise ValueError(f"West Street {x} {y} {z}: expected {want}, got {got}")

    stair = "stone_brick_stairs[facing=west,half=bottom,shape=straight,waterlogged=false]"
    for z in range(-8, -4):
        match(-23, 70, z, "stone" if z in (-8, -5) else "polished_andesite")
        for y in range(71, 75):
            match(-23, y, z, "air")
        for i in range(4):
            x, y = -24-i, 71+i
            old = "stone_bricks" if i<3 else {-7:"smooth_sandstone", -6:"polished_andesite"}.get(z, "polished_tuff")
            match(x, y, z, stair if upgraded else old)
            match(x, y+1, z, "air" if upgraded or i==3 else stair)
            for dy in (2, 3):
                match(x, y+dy, z, "air")
    match(-49, 90, -51, "polished_andesite")
    match(-49, 91, -51, "air" if upgraded else "crafting_table")
    match(-49, 92, -51, "air")
    if walk.kind(-49,93,-51)!="spruce_wall_sign":
        raise ValueError("missing sign on tower landing")
    match(-52, 90, -52, "stone_bricks")
    match(-52, 91, -52, "crafting_table" if upgraded else "air")
    match(-52, 92, -52, "air")
    match(0, 70, 0, "stone")
    points = [(x,71,0) for x in range(-20,1)]+[(-20,71,z) for z in range(-7,1)]
    points += [(x,71,-7) for x in range(-23,-19)]+[(x,75,-7) for x in range(-52,-27)]
    points += [(-40,75,z) for z in range(-15,-6)]+[(x,75,-15) for x in range(-44,-39)]
    points += [(-52,75,z) for z in range(-26,-6)]+[(x,75,-26) for x in range(-52,-48)]
    for z in range(-27,-61,-1):
        y = 75 + min(7,-z-27) + max(0,min(9,-z-35))
        if -44<=z<=-28 and z!=-35:
            if walk.kind(-49,y-1,z)!="stone_brick_stairs":
                raise ValueError(f"missing north stair at {z}")
        if z!=-51 or upgraded:
            points.append((-49,y,z))
    points += [(x,91,-60) for x in range(-49,-41)]+[(-42,91,z) for z in range(-66,-59)]
    for p in points:
        if not walk.safe(*p):
            raise ValueError(f"blocked footpath {p} {walk.describe(p)}")
    print("PASS West Street", "upgraded" if upgraded else "prior", "30 cells plus", len(set(points)), "walk points")


def verify(atlas, overworld, street=None):
    digest, _, zones = read(atlas)
    chunks = {(cx, cz) for _, (x, _, z, xx, _, zz), _ in zones
              for cx in range(x // 16, xx // 16 + 1)
              for cz in range(z // 16, zz // 16 + 1)}
    if not chunks:
        raise ValueError("empty district archive")
    world = World(overworld, optional=True)
    missing = []
    for cx, cz in sorted(chunks):
        raw = world.raw(cx, cz)
        if raw is None:
            missing.append((cx, cz))
            continue
        nbt = nbtlib.File.parse(io.BytesIO(zlib.decompress(raw)))
        stamp = nbt.get("ChunkBukkitValues", {}).get("qidengguild:atlas")
        if (int(nbt["xPos"]), int(nbt["zPos"])) != (cx, cz) or str(stamp) != digest:
            missing.append((cx, cz))
    if missing:
        raise ValueError(f"{len(missing)} missing or mismatched chunks, first 5: {missing[:5]}")
    print(f"PASS {len(chunks)} district chunk stamps match {digest}", flush=True)
    check(overworld)
    if street:
        west(world, street == 'west')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("atlas", type=Path)
    parser.add_argument("overworld", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--west", action="store_const", const="west", dest="street")
    group.add_argument("--prior", action="store_const", const="prior", dest="street")
    args = parser.parse_args()
    verify(args.atlas, args.overworld, args.street)
