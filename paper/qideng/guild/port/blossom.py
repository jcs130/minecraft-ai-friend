"""A small offline diff against a verified qd18b/19 world. No block entities."""
import argparse
from collections import Counter
from pathlib import Path
import hashlib
import re
from survey import World

SHIFT=(449,8,486)
LO=(-59,69,-34)
HI=(-24,95,15)
NATURAL=("air","grass_block","dirt","short_grass","lily_of_the_valley")
LEAVES="cherry_leaves[distance=1,persistent=true,waterlogged=false]"


class Garden:
    def __init__(self,source,target):
        self.source=World(source/"world")
        self.target=World(target)
        self.present=self.target.box(LO+HI)
        self.format=self.source.box(tuple(v-d for v,d in zip(LO+HI,SHIFT+SHIFT)))
        self.changes={}
        self.levels={}

    def original(self,x,y,z):
        return self.source.palette[self.format[y-LO[1],z-LO[2],x-LO[0]]]

    def before(self,x,y,z):
        return self.target.palette[self.present[y-LO[1],z-LO[2],x-LO[0]]]

    def current(self,x,y,z):
        return self.changes.get((x,y,z),self.before(x,y,z))

    def put(self,x,y,z,kind):
        assert all(LO[i]<=p<=HI[i] for i,p in enumerate((x,y,z)))
        self.changes[x,y,z]=kind

    def roof(self):
        # Restore the entire profile, including the fifteen stairs covered by the side arcade.
        for x in range(-49,-30):
            for z in range(-23,-8):
                for y in range(79,85):
                    b=self.original(x,y,z)
                    if b!=self.before(x,y,z):self.put(x,y,z,b)
        for x in (-47,-46,-45,-35,-34,-33):
            for y in range(75,79):
                # Original windows, sill and walls. Leave the open doorway and its signs alone.
                for z in (-10,-9):
                    b=self.original(x,y,z)
                    if self.before(x,y,z)!=b and not any(k in b for k in ("sign","banner","chest","barrel")):
                        self.put(x,y,z,b)
        for x in (-44,-36):
            for y in (77,78):
                self.put(x,y,-9,self.original(x,y,-9))
        for x in (-41,-39):
            self.put(x,77,-9,self.original(x,77,-9))
        assert sum(self.current(x,y,z).startswith("cherry_stairs") for x in range(-49,-30)
                   for z in range(-23,-8) for y in range(79,85))==240

    def soil(self,x,z):
        return max(y for y in range(69,82) if self.before(x,y,z).split("[")[0] in
                   ("dirt","stone","grass_block","stone_bricks","polished_tuff","polished_andesite"))

    def pond(self):
        # Keep the exact contour, dark stone, lantern and floating pads. The pre-existing road
        # falls in front of the building. Translate the whole little pool two blocks south.
        for x in range(-39,-34):
            for z in range(4,10):
                if z==4:continue  # the road edge is already solid
                if self.soil(x,z)<72:self.put(x,72,z,"grass_block")
                if -38<=x<=-36 and z<=8:
                    for h in (73,74):
                        if self.before(x,h,z)!="air":self.put(x,h,z,"air")
                    for h in (72,73):
                        old=self.original(x,h+3,z-2)
                        if old.split("[")[0] in ("lily_pad","lantern","cobblestone","water"):
                            self.put(x,h,z,old)
                    if self.before(x,71,z) in ("air","grass_block[snowy=false]"):
                        self.put(x,71,z,"clay" if (x+z)%3 else "mossy_cobblestone")
        # Front containment: step off the road onto flush smooth stone, never fill a road cell.
        for x in (-38,-37,-36):
            if self.before(x,72,4)=="air":self.put(x,72,4,"smooth_stone")
        for x,z in [(-35,5),(-35,6),(-35,7),(-35,8),(-35,9),(-36,9),(-37,9),(-38,9),
                    (-39,9),(-39,8),(-39,7),(-39,6)]:
            y=max(72,self.soil(x,z))
            self.put(x,y,z,"moss_block" if (x+z)%4==0 else "grass_block")
            if (x,z) in ((-35,5),(-35,7),(-36,9),(-39,6),(-39,9)):
                self.put(x,y+1,z,"pink_petals[flower_amount=4,facing=south]")
        wet=[p for p,k in self.changes.items() if k.startswith("water")]
        assert len(wet)==11
        for x,y,z in wet:
            for dx,dz in ((1,0),(-1,0),(0,-1),(0,1)):
                assert self.current(x+dx,y,z+dz).split("[")[0] not in ("air","short_grass","lily_of_the_valley")
            assert self.current(x,y-1,z)!="air"

    def walk(self):
        # Trace the existing road across the lawn. Old masonry and road lights are left intact.
        for x in range(-41,-38):
            for z in range(-2,1):
                self.put(x,72,z,"smooth_sandstone" if x==-40 else "mossy_stone_bricks" if (x+z)%3==0 else "polished_andesite")
                if self.current(x,73,z)!="air":self.put(x,73,z,"air")
        for x,z in [(-42,-2),(-42,0),(-38,-2),(-38,-1),(-42,8),(-39,8),(-37,-1)]:
            h=self.soil(x,z)+1
            if self.current(x,h,z).split("[")[0] in NATURAL:
                self.put(x,h,z,"pink_petals[flower_amount=4]" if z in (-2,8) else "flowering_azalea")
        for x,z in [(-43,-2),(-37,-2),(-42,8)]:
            h=self.soil(x,z)+1
            for i,k in enumerate(("mossy_cobblestone_wall","lantern")):
                self.put(x,h+i,z,k)
        # A shallow pair of steps connects the garden to the gallery. No jump from the pond.
        for x in (-40,-39):
            self.put(x,73,7,"cherry_stairs[facing=south]")
            self.put(x,74,8,"cherry_stairs[facing=south]")
        self.put(-39,74,9,"cherry_planks")
        for x,z in ((-40,6),(-39,6)):
            self.put(x,72,z,"polished_andesite")
            self.put(x,73,z,"air")
        for y in range(74,78):
            for z in range(7,10):
                if y>73+(z>=8):assert self.current(-40,y,z)=="air"
        for z in (-5,-4,-3):
            assert self.current(-40,69-z,z).startswith("stone_brick_stairs")

    def gallery(self):
        # The curved ring road and tower walk stay intact. South-facing slope above the pond.
        for x in range(-49,-39):
            pier=(x+49)%3==0
            for z in range(9,13):
                h=75 if z>9 or x<-46 else 74
                floor=self.soil(x,z)
                for y in range(floor+1,h):self.put(x,y,z,"stone_bricks")
                for y in range(h+1,81):self.put(x,y,z,"air")
                self.put(x,h,z,("polished_tuff" if z in (9,12) or pier else "cherry_planks"))
            for y in range(76,79):
                self.put(x,y,12,"stripped_dark_oak_log" if pier else "stripped_spruce_log" if y<78 else "cherry_planks")
            if pier:
                self.put(x,78,11,"dark_oak_log[axis=z]")
                self.put(x,77,11,"lantern[hanging=true]")
            self.put(x,79,12,"dark_oak_log[axis=x]")
            self.put(x,79,11,"cherry_stairs[facing=south]")
            self.put(x,80,12,"cherry_slab")
            self.put(x,79,13,"cherry_stairs[facing=north]")
            self.put(x,79,10,"cherry_slab[type=top]")
        for x in (-48,-45,-42):
            for n in range(2):
                for y in (76,77):
                    assert self.current(x+n,y,11)=="air" and self.current(x+n,y,12)=="stripped_spruce_log"

    def tree(self,x,z,h,lean):
        base=self.soil(x,z)
        assert self.before(x,base,z).startswith(("grass_block","dirt","polished_tuff","polished_andesite","stone_bricks"))
        if not self.before(x,base,z).startswith("grass_block"):self.put(x,base,z,"moss_block")
        for y in range(base+1,h-1):self.put(x,y,z,"cherry_log")
        for dx,dz in ((lean,0),(-lean,0),(0,1),(0,-1)):
            y=h-3+((dx+2*dz+3)%2)
            for j in range(1,3):self.put(x+dx*j,y,z+dz*j,"cherry_log[axis="+("x" if dx else "z")+"]")
            self.put(x+2*dx,y+1,z+2*dz,"cherry_log")
        for dx in range(-4,5):
            for dz in range(-3,4):
                for dy in range(-3,3):
                    s=(x*29+dx*31+dz*17+dy*13)%11
                    r=(dx-lean*.35)**2+(dz*1.12)**2
                    if r>(3,10,15,15,11,5)[dy+3]+s*.53-2.4:continue
                    if dy==-3 and s<8:continue
                    a,b,c=x+dx,h+dy,z+dz
                    if not (LO[0]<=a<=HI[0] and LO[2]<=c<=HI[2]):continue
                    if self.current(a,b,c)=="air":self.put(a,b,c,LEAVES)
        if self.current(x+lean*2,h-4,z)=="air" and self.current(x+lean*2,h-3,z)!="air":
            self.put(x+lean*2,h-4,z,"lantern[hanging=true]")

    def orchard(self):
        # Reuse the original tree silhouettes, even the leaning branches in the photograph.
        for x in range(-55,-35):
            for y in range(79,89):
                for z in range(-5,12):
                    b=self.original(x,y,z)
                    if self.current(x,y,z)!="air":continue
                    if b.startswith("cherry_leaves"):self.put(x,y,z,LEAVES)
                    if b.startswith(("cherry_log","lantern")):self.put(x,y,z,b)
        for x,z,top in [(-52,-2,83),(-47,-2,82),(-41,7,81)]:
            for y in range(self.soil(x,z)+1,top+1):self.put(x,y,z,"cherry_log")
        for z in range(3,8):self.put(-41,81,z,"cherry_log[axis=z]")
        self.put(-41,81,8,"cherry_log[axis=x]")
        for x,z,h,side in ((-30,-2,79,-1),(-32,8,81,1),(-52,1,84,1),(-55,-30,87,1),(-31,-30,82,1)):
            self.tree(x,z,h,side)
        for x,z in [(-49,-1),(-44,2),(-45,2),(-44,4),(-34,7),(-32,6),(-31,6),(-50,-1)]:
            y=self.soil(x,z)
            if not self.current(x,y,z).startswith("grass_block"):continue
            if self.current(x,y+1,z).split("[")[0] not in NATURAL:continue
            if x in (-34,-49,-44,-32):
                self.put(x,y+1,z,"pink_petals[flower_amount=3]")
            else:
                for i in range(1,7):
                    if self.current(x,y+i,z).split("[")[0] not in ("air","short_grass","lily_of_the_valley"):break
                    leaves=("large" if i>=5 else "small" if i==4 else "none")
                    self.put(x,y+i,z,f"bamboo[age=1,leaves={leaves},stage=1]")
        # Keep beams and leaves out of the gallery sign and all 12 frame cells.
        for x in range(-49,-39):
            for y in range(76,78):
                for z in (9,10,11):
                    assert not self.current(x,y,z).startswith("cherry_log")

    def make(self):
        self.roof()
        self.pond()
        self.gallery()
        self.orchard()
        self.walk()
        rows=[]
        for (x,y,z),kind in sorted(self.changes.items()):
            before=self.before(x,y,z)
            if kind==before:continue
            old=before.split("[")[0]
            if old not in NATURAL and not (-49<=x<=-31 and y>=75 and -23<=z<=-9):
                raise ValueError(("street conflict",x,y,z,before,kind))
            if any(q in before+kind for q in ("chest","barrel","sign","book","spawner","command_block","piston","portal")):
                raise ValueError(("special",x,y,z,before,kind))
            if not all(re.fullmatch(r"[a-z0-9_]+(?:\[[a-z0-9_=,]+\])?",s) for s in (before,kind)):
                raise ValueError("bad state")
            rows.append((x,y,z,before,kind))
        return rows


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--old",type=Path,required=True,help="closed, read-only source server snapshot")
    p.add_argument("--current",type=Path,required=True,help="closed qd19 overworld")
    p.add_argument("--out",type=Path,required=True)
    a=p.parse_args()
    path=a.out.absolute()
    if path.resolve()!=path or any(path.is_relative_to(s.resolve()) for s in (a.old,a.current,Path(__file__).parents[4])):
        raise ValueError("store separately")
    rows=Garden(a.old,a.current).make()
    body="QDG1\n"+"".join("\t".join(map(str,r))+"\n" for r in rows)
    with path.open("xb") as f:f.write(body.encode("ascii"))
    print("garden",len(rows),hashlib.sha256(body.encode("ascii")).hexdigest())
    print(Counter(row[-1].split("[")[0] for row in rows))


if __name__=="__main__":main()
