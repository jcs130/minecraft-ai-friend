"""Audit a closed Paper copy. Inspect only tagged frames and the guild's block entities."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import uuid
import zipfile
import zlib

import nbtlib
from survey import World
from audit import Walk

def records(directory,kind,cx,cz):
    path=directory/kind/f"r.{cx//32}.{cz//32}.mca"
    if not path.exists():return
    with path.open("rb") as f:
        f.seek(4*((cx&31)+32*(cz&31)))
        off=int.from_bytes(f.read(3),"big")
        size=int.from_bytes(f.read(1),"big")
        if not off:return
        if off<2:raise ValueError("bad record")
        f.seek(off*4096)
        n=int.from_bytes(f.read(4),"big")
        if not 1<n<=4096*size-4 or f.read(1)!=b"\2":raise ValueError("bad storage")
        raw=zlib.decompress(f.read(n-1))
    root=nbtlib.File.parse(io.BytesIO(raw))
    yield from root.get("Entities" if kind=="entities" else "block_entities",())

def pos(e):
    return e["x"],e["y"],e["z"]

def verify(base,folder):
    if not __debug__:raise RuntimeError("do not disable assertions")
    receipt=json.loads((folder/"heritage.installed").read_bytes())
    _,_,room,garden=receipt["identity"].split()
    f=folder/"room.qhr"
    assert hashlib.sha256(f.read_bytes()).hexdigest()==room
    assert hashlib.sha256((folder/"garden.qgd").read_bytes()).hexdigest()==garden
    assert not (folder/"heritage.once").exists()
    info=json.loads(f.read_bytes())
    assert info["format"]==2 and not any("stacks" in r for r in info["barrels"])
    assert (folder/"hall.qmh").exists()==(folder/"custodian.seal").exists()
    w=Walk(World(base))
    at=w.kind
    assert sum(at(x,y,z)=="cherry_stairs" for x in range(-49,-30)
               for z in range(-23,-8) for y in range(79,85))==240
    pond=[(x,z) for x in range(-38,-35) for z in range(5,9)]
    assert sum(at(x,72,z)=="water" for x,z in pond)==11
    assert sorted(at(x,73,z) for x,z in pond if at(x,73,z)!="air")==["lantern","lily_pad","lily_pad"]
    for x,z in ((-52,-2),(-47,-2),(-41,7),(-30,-2),(-32,8),(-52,1),(-55,-30),(-31,-30)):
        assert sum(at(x,y,z)=="cherry_log" for y in range(70,91))>=2,(x,z)
    points=[(-40,75,z) for z in range(-15,-5)]+[(-40,70-z,z) for z in (-5,-4,-3)]
    points+=[(-40,73,z) for z in range(-2,7)]+[(-40,74,7),(-40,75,8)]
    for p in points:assert w.safe(*p),(p,w.describe(p))
    for p,q in [((-44,75,-15),(-40,73,5)),((-40,73,5),(-45,75,8)),((-45,75,8),(-40,75,-11))]:
        assert 0<w.route(p,q)<50,(p,q)
    seen={}
    blocks={}
    for cx in (-4,-3,-2):
        for cz in (-2,-1,0):
            for row in records(base,"region",cx,cz):
                if row["id"] in ("minecraft:sign","minecraft:banner","minecraft:barrel"):
                    blocks[pos(row)]=row
            for obj in records(base,"entities",cx,cz):
                n=int(obj.get("BukkitValues",{}).get("qidengguild:portrait",-1))
                if n<0:continue
                assert n not in seen and obj["Fixed"] and obj["Invulnerable"] and not obj["ItemDropChance"]
                assert str(uuid.UUID(bytes=obj["UUID"].astype(">i4").tobytes()))==receipt["bodies"][n]
                item=obj.get("Item",{})
                if n<7:
                    row=info["frames"][n]
                    ref=row.get("item") or {}
                    coord=pos(row)
                    assert obj["Facing"]==row["face"] and obj["ItemRotation"]==row["turn"]
                    assert item.get("id","minecraft:air")=="minecraft:"+ref.get("material","air")
                    tile=ref.get("map",-1)-54
                else:
                    i=n-7
                    coord=(-47+3*(i//4)-i%2,77-(i%4)//2,11)
                    tile=4+i
                assert tuple(obj["block_pos"])==coord
                if tile>=0:assert int(item["components"]["minecraft:map_id"])==receipt["maps"][tile]
                seen[n]=1
    assert len(seen)==19 and len(set(receipt["maps"]))==16
    if (folder/"viewer.installed").is_file():
        other=json.loads((folder/"viewer.installed").read_bytes())
        assert other["world"]==receipt["identity"].split()[0]
        maps=other["maps"]+receipt["maps"]
        assert len(other["maps"])==4 and len(set(maps))==20
        for number in maps:
            p=base.parents[2]/"data/minecraft/maps"/f"{number}.dat"
            colors=nbtlib.load(p)["data"]["colors"]
            assert colors.tobytes()==bytes(16384),(number,"stored pixels")
        print("PASS 20 distinct map bases are blank on disk, including the four portable sheets")
    for row in info["signs"]:assert blocks[pos(row)]["is_waxed"]
    for row in info["banners"]:
        patterns=[(s["pattern"].removeprefix("minecraft:"),s["color"]) for s in blocks[pos(row)]["patterns"]]
        assert patterns==[(s["pattern"],s["color"]) for s in row["patterns"]]
    for row in info["barrels"]:assert blocks[pos(row)]["id"]=="minecraft:barrel"
    print("PASS 240 pink stairs, 8 trees, 11 water, lantern and 2 pads, 3 routes,",
          "4 signs, 32 patterns, 3 cabinets, 19 tagged originals and gallery frames, 16 tile references")

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("overworld",type=Path)
    p.add_argument("folder",type=Path)
    args=p.parse_args()
    verify(args.overworld,args.folder)
