"""Create an install-once .qba block atlas from a READ ONLY approved snapshot.

No entity, item, sign text, command, UUID, chunk NBT or player record is copied.
Keep the result with the site operator. The code and authored catalogue are public.
"""
from pathlib import Path
import argparse
import gzip
import hashlib
import json
import re
import struct
import numpy as np
from survey import World
from catalog import build, encode, read, delta, gate, add, ROOT, SITES, MUSTER, EXTRA, RADII, CENTERS, DX, DZ, Y

CATALOG=ROOT/"guild/src/main/resources/expeditions.json"
MATERIAL=re.compile(r"[a-z0-9_]+(?:\[[a-z0-9_=,]+\])?")
SKIP=65535


def clean(name):
    if not MATERIAL.fullmatch(name):
        raise ValueError("unsupported block "+name)
    block=name.split("[")[0]
    if block in {"command_block","repeating_command_block","chain_command_block","end_gateway",
                 "spawner","trial_spawner","vault","jigsaw","structure_block","structure_void","nether_portal",
                 "end_portal","sculk_shrieker","tnt","respawn_anchor","suspicious_gravel","suspicious_sand"}:
        return "chiseled_stone_bricks"
    if block in {"player_head","player_wall_head","creaking_heart","piston_head","moving_piston","fire","soul_fire",
                 "cave_air","void_air"}:
        return "air"
    if block in {"chain","grass"}:
        return ("iron_chain" if block=="chain" else "short_grass")+name[len(block):]
    if block.endswith("_leaves"):
        name=name.replace("persistent=false","persistent=true")
    if block.endswith("_button") or block.endswith("_pressure_plate"):
        name=name.replace("powered=true","powered=false")
    if "chest" in block:
        name=name.replace("open=true","open=false")
    if block.endswith("_door") or block.endswith("_fence_gate"):
        name=name.replace("open=true","open=false").replace("powered=true","powered=false")
    return name.replace("occupied=true","occupied=false").replace("has_record=true","has_record=false")


class Stamp:
    def __init__(self,art,label,bounds):
        self.art=art
        self.label=label
        x,y,z,X,Y,Z=self.bounds=tuple(bounds)
        self.data=np.full((Y-y+1,Z-z+1,X-x+1),SKIP,np.uint16)
        art.zones.append(self)

    def area(self,x,y,z,X,Y,Z):
        a,b,c,d,e,f=self.bounds
        if not(a<=x<=X<=d and b<=y<=Y<=e and c<=z<=Z<=f):
            raise ValueError((self.bounds,(x,y,z,X,Y,Z)))
        return np.s_[y-b:Y+1-b,z-c:Z+1-c,x-a:X+1-a]

    def fill(self,x,y,z,X,Y,Z,name):
        self.data[self.area(x,y,z,X,Y,Z)]=self.art.idx(name)

    def at(self,x,y,z,name):
        self.fill(x,y,z,x,y,z,name)

    def paste(self,world,coords,shift,mask=None):
        blocks=world.box(coords)
        start=add(coords[:3],shift)
        end=add(coords[3:],shift)
        target=self.data[self.area(*start,*end)]
        table=np.zeros(len(world.palette),np.uint16)
        for i in np.unique(blocks):
            table[i]=self.art.idx(clean(world.palette[i]))
        if mask is None:
            target[:]=table[blocks]
        else:
            include=mask(blocks,world.palette)
            target[include]=table[blocks[include]]

    def streetlight(self,x,y,z):
        self.at(x,y,z,"chiseled_tuff_bricks")
        self.fill(x,y+1,z,x,y+2,z,"dark_oak_fence")
        self.at(x,y+3,z,"ochre_froglight")
        self.at(x,y+4,z,"dark_prismarine_slab")


class Atlas:
    def __init__(self):
        self.table={}
        self.zones=[]
        self.idx("air")

    def idx(self,name):
        return self.table.setdefault(name,len(self.table))

    def copy(self,world,label,coords,shift):
        box=add(coords[:3],shift)+add(coords[3:],shift)
        obj=Stamp(self,label,box)
        obj.paste(world,coords,shift)
        return obj

    def write(self,file,catalog):
        if len(self.table)>4095:
            raise ValueError("excessive palette")
        body=bytearray(b"QDG2")
        body.extend(hashlib.sha256(encode(catalog).encode()).digest())
        def number(n):
            body.extend(struct.pack(">i",n))
        def string(s):
            data=s.encode("ascii")
            number(len(data))
            body.extend(data)
        number(len(self.table))
        for name in self.table:
            string(name)
        number(len(self.zones))
        for zone in self.zones:
            string(zone.label)
            for i in zone.bounds:
                number(i)
            body.extend(zone.data.astype(">u2").tobytes())
        raw=gzip.compress(body,compresslevel=9,mtime=0)
        file.parent.mkdir(parents=True,exist_ok=True)
        file.write_bytes(raw)
        print("Atlas",len(self.table),"states",len(self.zones),"regions",
              sum(int(np.count_nonzero(z.data!=SKIP)) for z in self.zones),"visits",len(raw),"bytes",
              "sha256",hashlib.sha256(raw).hexdigest())


def city(art,world):
    # The original guild front door is now on Cloud Ferry's western road.
    h=Stamp(art,"guild",[-56,63,-31,-24,96,-2])
    for x in range(-54,-25):
        for z in range(-28,-4):
            if x<-52 and z<-25:
                continue
            edge=x in (-54,-26) or z in (-28,-5)
            h.fill(x,63,z,x,73,z,"stone_bricks" if edge else "stone")
            tile="polished_andesite"
            if edge or (x in (-50,-30) or z in (-26,-8)):
                tile="polished_tuff"
            elif x in (-42,-38) or z==-7:
                tile="smooth_sandstone"
            elif (x+z)%7==0:
                tile="andesite"
            h.at(x,74,z,tile)
            h.fill(x,75,z,x,96,z,"air")
    # Only the hall shell and furniture. Replace library text and clear inaccessible interiors.
    h.paste(world,[-498,66,-509,-480,76,-495],[449,8,486])
    h.fill(-44,74,-9,-38,74,-9,"spruce_planks")
    h.fill(-41,75,-9,-39,77,-9,"air")
    h.fill(-41,75,-10,-39,76,-10,"air")
    h.fill(-41,74,-10,-39,74,-10,"spruce_planks")
    # Two cherry door leaves folded back against the jambs of the permanent arch.
    for x,hinge in [(-41,"right"),(-39,"left")]:
        for y,half in [(75,"lower"),(76,"upper")]:
            h.at(x,y,-10,f"cherry_door[facing=south,half={half},hinge={hinge},open=true,powered=false]")
    # Restore the walkable porch around the open southern exit, away from the three door leaves.
    for x in range(-49,-30):
        for z in (-23,-9):
            if x not in (-43,-42,-41,-40,-39,-38,-37):
                h.at(x,74,z,"polished_tuff")
    # Separate, empty public double chests. No private chest or inventory is migrated.
    for z in (-20,-17,-14,-11):
        h.at(-28,75,z,"chest[facing=south,type=right]")
        h.at(-27,75,z,"chest[facing=south,type=left]")
    for x in (-30,-26):
        for z in (-22,-10):
            h.fill(x,75,z,x,78,z,"stripped_dark_oak_log")
    for y in range(3):
        h.fill(-31+y,79+y,-23,-25-y,79+y,-9,"dark_prismarine_slab")
    for z in (-22,-18,-14,-10):
        h.at(-28,80,z,"lantern[hanging=true]")
    # Exchange booth, three public service bells, flower boxes beside the stair.
    for x in (-51,-46,-34,-29):
        h.streetlight(x,75,-6)
    for x in (-52,-30):
        h.streetlight(x,75,-25)
    for x in (-49,-48,-47,-33,-32,-31):
        h.at(x,75,-6,"grass_block")
        h.at(x,76,-6,"pink_petals[flower_amount=4]")
    for i in range(3):
        z=-5+i
        h.fill(-44,74-i,z,-36,96,z,"air")
        h.fill(-44,73-i,z,-36,73-i,z,"stone_bricks")
        h.fill(-43,74-i,z,-37,74-i,z,"stone_brick_stairs[facing=north]")
    # Side walk from the old city ring road. Keep the old street itself clear.
    for i in range(3):
        x=-26+i
        h.fill(x,74-i,-8,x,96,-5,"air")
        h.fill(x,71,-8,x,73-i,-5,"stone_bricks")
        h.fill(x,74-i,-8,x,74-i,-5,"stone_brick_stairs[facing=west]")
    # Two aprons lead to the trial tower and give the crowd room to circulate.
    for x in range(-55,-49):
        for z in range(-29,-4):
            h.fill(x,75,z,x,96,z,"air")
            h.at(x,74,z,"polished_tuff" if x in (-55,-50) else "stone_bricks")
    for z in (-23,-15,-7):
        h.streetlight(-55,75,z)
    return h


def tower(art,world):
    for x,y,r in zip(CENTERS,Y,RADII,strict=True):
        art.copy(world,"trial",[x-r,y,-305-r,x+r,y+7,-305+r],[DX,0,DZ])
    deck=Stamp(art,"trial",[-65,76,-90,-20,120,-35])
    # The original north bridge, buttons, supply and rest area sit above a new terraced keep.
    for x in range(-62,-20):
        for z in range(-82,-44):
            if abs(x+42)+abs(z+62)>32:
                continue
            u,v=abs(x+42),abs(z+62)
            if max(u,v)>16 and not (-61<=x<=-53 or -30<=x<=-20 or -45<=x<=-39):
                continue
            deck.fill(x,87,z,x,119,z,"air")
            deck.fill(x,76,z,x,89,z,"tuff_bricks" if max(u,v)>14 else "stone")
            deck.at(x,90,z,"polished_tuff" if max(u,v)>14 else "polished_andesite")
            if max(u,v)==16 and (u>=6 and v>=6):
                deck.at(x,91,z,"polished_blackstone_brick_wall")
    deck.paste(world,[-602,90,-317,-578,96,-293],[DX,0,DZ])
    deck.paste(world,[-577,90,-310,-569,98,-302],[DX,0,DZ])
    deck.paste(world,[-592,90,-325,-588,95,-318],[DX,0,DZ])
    # Preserve the reception desk and north bridge. New arched south connection from the guild.
    deck.fill(-50,91,-50,-46,95,-50,"air")
    deck.fill(-50,90,-51,-46,90,-45,"polished_andesite")
    deck.fill(-50,91,-49,-46,96,-45,"air")
    for x in (-51,-45):
        deck.fill(x,91,-50,x,95,-50,"chiseled_tuff_bricks")
        deck.at(x,96,-50,"ochre_froglight")
        deck.at(x,97,-50,"dark_prismarine_slab")
        for z in (-49,-48,-47,-46,-45):
            deck.at(x,91,z,"stone_brick_wall")
    deck.fill(-50,95,-50,-46,95,-50,"cut_copper")
    deck.fill(-51,96,-49,-45,96,-49,"dark_prismarine_slab")
    deck.fill(-50,96,-50,-46,96,-50,"dark_prismarine")
    for x in (-50,-46):
        deck.at(x,94,-50,"lantern[hanging=true]")
    # Retain the original three-wide north entrance. Its balcony overlooks the valley.
    for x in range(-47,-36):
        for z in range(-84,-77):
            deck.fill(x,79,z,x,89,z,"tuff_bricks")
            deck.at(x,90,z,"polished_tuff")
            deck.fill(x,91,z,x,120,z,"air")
            if z==-84 or x in (-47,-37):
                deck.at(x,91,z,"polished_blackstone_brick_wall")
    deck.paste(world,[-591,91,-325,-589,97,-319],[DX,0,DZ])
    # Five-wide 16 step climb with two landings, a bevelled parapet and repeating guide lights.
    path=Stamp(art,"trial",[-53,65,-45,-42,110,-27])
    for i in range(19):
        z=-27-i
        flat=i in (0,8,18)
        level=74+min(16,i-int(i>=8))
        for x in range(-53,-41):
            edge=x in (-51,-45)
            walk=-50<=x<=-46
            y=level
            if not edge and not walk:
                if i<2:
                    continue
                y=level-1
            path.fill(x,65,z,x,y-1,z,"stone_bricks" if edge else "stone")
            path.fill(x,y,z,x,110,z,"air")
            path.at(x,y,z,("stone_brick_stairs[facing=north]" if not flat else "polished_andesite")
                    if walk else "chiseled_tuff_bricks" if edge else "moss_block")
            if edge:
                path.at(x,y+1,z,"stone_brick_wall")
                if i in (0,4,8,12,16):
                    path.at(x,y+2,z,"lantern")
            elif not walk and (i+x)%3==0:
                path.at(x,y+1,z,"azalea")
    # Corner turrets distinguish the tower from a flat combat deck at a distance.
    for x,z in [(-57,-77),(-27,-77),(-57,-47),(-27,-47)]:
        for dx in range(-3,4):
            for dz in range(-3,4):
                if abs(dx)+abs(dz)>5:
                    continue
                px,pz=x+dx,z+dz
                edge=max(abs(dx),abs(dz))==3 or abs(dx)+abs(dz)==5
                deck.fill(px,76,pz,px,92,pz,"tuff_bricks")
                deck.fill(px,93,pz,px,104,pz,"polished_deepslate" if edge else "air")
                for h in (92,99,104):
                    deck.at(px,h,pz,"cut_copper")
                if edge and (dx==0 or dz==0):
                    deck.fill(px,95,pz,px,97,pz,"ochre_froglight")
                    deck.fill(px,101,pz,px,102,pz,"pearlescent_froglight")
        for i,r in enumerate([4,3,2,3,2,1,1,0]):
            for dx in range(-r,r+1):
                for dz in range(-r,r+1):
                    if r>2 and abs(dx)+abs(dz)>=2*r:
                        continue
                    deck.at(x+dx,105+i,z+dz,"oxidized_cut_copper" if i not in (2,6) else "cut_copper")
        deck.fill(x,113,z,x,114,z,"dark_oak_fence")
        deck.at(x,115,z,"ochre_froglight")
        deck.at(x,116,z,"lightning_rod")
    for x in (-51,-33):
        for z in (-78,-46):
            deck.streetlight(x,91,z)
    for x,z in [(-60,-60),(-60,-70),(-24,-70),(-24,-56),(-46,-83),(-38,-83)]:
        deck.streetlight(x,91,z)


def station(art,key,source,world,shift):
    x,y,z=gate(key)
    s=Stamp(art,key,[x-8,y-14,z-8,x+8,min(319,y+24),z+8])
    water=key in ("corsair_cove","tide_sanctum","sunken_dynasty","void_citadel")
    stone="dark_prismarine" if water else "polished_tuff"
    for i in range(-7,8):
        for j in range(-7,8):
            if abs(i)+abs(j)>11:
                continue
            X,Z=x+i,z+j
            s.fill(X,y,Z,X,y+23,Z,"air")
            edge=abs(i)+abs(j)==11 or max(abs(i),abs(j))==7
            if water:
                s.at(X,y-2,Z,stone)
                if i%4==0 and j%4==0:
                    s.fill(X,y-14,Z,X,y-2,Z,"stripped_spruce_log")
            else:
                s.fill(X,y-12,Z,X,y-2,Z,"chiseled_tuff_bricks" if edge else "stone")
            s.at(X,y-1,Z,stone if edge else ("spruce_planks" if water else "stone_bricks"))
            if edge and (abs(i)>=2 and abs(j)>=2):
                s.at(X,y,Z,"spruce_fence" if water else "stone_brick_wall")
    if key in EXTRA:
        s.at(x,y-1,z,"ochre_froglight")
        s.at(x,y-1,z+2,"chiseled_stone_bricks")
        s.at(x,y,z+2,"stone_button[face=floor,facing=north]")
    else:
        a,b,c=source["approach"]["entry"]
        s.paste(world,[a-3,b-1,c-3,a+3,b+4,c+3],shift)
    for i in [-5,5]:
        for j in [-5,5]:
            s.streetlight(x+i,y,z+j)
    for i,name in enumerate(("crafting_table","furnace[facing=west]","anvil","grindstone[facing=west]")):
        s.at(x+5,y,z-2+i,name)
    # Restore unambiguous clearance above the arrival at every station.
    s.fill(x,y,z,x,y+2,z,"air")
    s.at(x,y-1,z,"ochre_froglight")
    s.at(x,y,z+2,"stone_button[face=floor,facing=north]")
    s.at(x,y-1,z+2,"chiseled_stone_bricks")
    s.at(x-5,y,z-1,"chest[facing=east,type=left]")
    s.at(x-5,y,z,"chest[facing=east,type=right]")


def ruins(art,root,legacy):
    worlds={key:World(root/key) for key in ["world","aincrad"]}
    for key in SITES:
        source=legacy[key]
        w=worlds[source["world"]]
        shift=delta(key,source)
        if key=="illager_camp":
            boxes=source["protection-boxes"]
        elif key=="sunken_dynasty":
            boxes=[[-275,51,361,-218,88,403]]
        else:
            # The source guard includes generic ground protections. Import authored rooms and corridors only.
            boxes=source["protection-boxes"][-(2*len(source["rooms"])-1):]
        for box in boxes:
            art.copy(w,key,box,shift)
        station(art,key,source,w,shift)


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--snapshot",type=Path,required=True,help="Owner-approved backup root containing plugins, world and aincrad")
    ap.add_argument("--out",type=Path,required=True)
    ap.add_argument("--catalog",type=Path,help="Also write a reviewed public rules file")
    args=ap.parse_args()
    root=args.snapshot.resolve(strict=True)
    dest=args.out.resolve()
    if root in dest.parents or ROOT in dest.parents:
        raise ValueError("Store the site atlas outside the world and repository")
    af=root/"plugins/AgentFriend"
    data=build(af)
    if args.catalog:
        args.catalog.parent.mkdir(exist_ok=True,parents=True)
        args.catalog.write_text(encode(data),"utf8",newline="\n")
    if CATALOG.read_text("utf8")!=encode(data):
        raise ValueError("runtime configuration differs from the published encounter set")
    art=Atlas()
    surface=World(root/"world")
    city(art,surface)
    tower(art,surface)
    ruins(art,root,read(af/"dungeons.yml")["sites"])
    from plaza import finish
    finish(art)
    from shore import fit
    fit(art)
    art.write(dest,data)


if __name__=="__main__":
    main()
