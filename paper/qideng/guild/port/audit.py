"""Offline smoke checks on a disposable, saved Paper overworld. Never scans entities."""
import argparse
from collections import deque,Counter
from functools import lru_cache
from pathlib import Path
import json
from survey import World

CATALOG=Path(__file__).resolve().parents[1]/"src/main/resources/expeditions.json"
EMPTY={"air","cave_air","void_air","short_grass","tall_grass","grass","torch","wall_torch",
       "soul_torch","soul_wall_torch","redstone_wire","tripwire","vine","glow_lichen","seagrass",
       "rail","powered_rail","snow","light","fern","large_fern","pink_petals","ladder"}
RISK={"lava","water","cactus","cobweb","sweet_berry_bush","magma_block","campfire","soul_campfire",
      "pointed_dripstone","powder_snow","fire","soul_fire","wither_rose","iron_bars","bamboo","chain",
      "iron_chain","lantern","soul_lantern","end_rod","flower_pot","candle","brewing_stand","scaffolding"}


def air(kind):
    return kind in EMPTY or kind.endswith(("_button","_carpet","_sign","_banner","_pressure_plate"))


def solid(kind):
    return not air(kind) and kind not in RISK and not kind.endswith(("_fence","_gate","_wall","_pane","_door","_candle"))


class Walk:
    def __init__(self,w):
        self.w=w

    @lru_cache(maxsize=150000)
    def kind(self,x,y,z):
        if y<-64 or y>319:
            return "lava"
        data=self.w.chunk(x//16,z//16)
        if data is None:
            return "lava"
        return self.w.palette[data[y+64,z%16,x%16]].split("[",1)[0]

    def safe(self,x,y,z):
        return solid(self.kind(x,y-1,z)) and air(self.kind(x,y,z)) and air(self.kind(x,y+1,z))

    def describe(self,pos):
        x,y,z=pos
        return ",".join(self.kind(x,y+i,z) for i in (-1,0,1))

    def route(self,a,b,padding=10):
        lo=[min(x,y)-padding for x,y in zip(a,b)]
        hi=[max(x,y)+padding for x,y in zip(a,b)]
        queue=deque([(*a,0)])
        seen={tuple(a)}
        while queue:
            x,y,z,n=queue.popleft()
            if (x,y,z)==tuple(b):
                return n
            for i,k in ((x+1,z),(x-1,z),(x,z+1),(x,z-1)):
                if not(lo[0]<=i<=hi[0] and lo[2]<=k<=hi[2]):continue
                for j in (y,y+1,y-1,y-2):
                    if j<lo[1] or j>hi[1] or (i,j,k) in seen or not self.safe(i,j,k):
                        continue
                    if j>y and not air(self.kind(x,y+2,z)):
                        continue
                    if j<y and not all(air(self.kind(i,v,k)) for v in range(j+2,y+2)):
                        continue
                    seen.add((i,j,k))
                    queue.append((i,j,k,n+1))
        return None


def check(path):
    data=json.loads(CATALOG.read_text("utf8"))
    w=World(path,optional=True)
    walk=Walk(w)
    errors=[]
    def expect(ok,*msg):
        if not ok:errors.append(msg)
    candidates=Counter()
    totals=Counter()
    for site in data["sites"]:
        key=site["id"]
        gate=site["gate"]
        button=site["button"]
        expect(walk.safe(*gate),key,"gate",gate,walk.describe(gate))
        expect(walk.kind(*button).endswith("_button"),key,"button",button,walk.kind(*button))
        last=None
        for i,r in enumerate(site["rooms"],1):
            totals["rooms"]+=1
            center=r["center"]
            expect(walk.safe(*center),key,i,"center",center,walk.describe(center))
            spawns=r["spawns"]
            spots=[p for p in spawns if walk.safe(*p)]
            candidates[key]+=len(spots)
            totals["safe"]+=len(spots)
            totals["spawns"]+=len(spawns)
            expect(len(spots)==len(spawns),key,i,"spawns",len(spots),len(spawns))
            if last and key!="trial":
                steps=walk.route(last,center)
                expect(steps is not None,key,i,"walk from",last,"to",center)
                if steps:totals["passages"]+=1
            last=center
    for p in ((-40,75,-12),(-44,75,-12),(-48,75,-26),(-48,91,-49),(-48,91,-61)):
        expect(walk.safe(*p),"guild",p,walk.describe(p))
    for a,b in (((-40,75,-12),(-48,75,-26)),((-48,75,-26),(-42,91,-71)),
                ((-40,75,-12),(-28,75,-10))):
        expect(walk.route(a,b,21),"city",a,b)
    for z in [-70,-67,-64]:
        expect(walk.kind(-48,92,z).endswith("_button"),"trial",z,walk.kind(-48,92,z))
    for e in errors:print("ISSUE",*e)
    print("Saved-world survey",dict(totals),len(errors),"issues")
    if errors:raise SystemExit(1)


if __name__=="__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("overworld",type=Path)
    check(ap.parse_args().overworld)
