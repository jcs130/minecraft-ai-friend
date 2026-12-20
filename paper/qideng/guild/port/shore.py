"""Fit the old maritime rooms to the surveyed ocean of the new overworld.

Keep the real paths at their old elevations. Source sand, cliff cuts and water levels
are terrain, not architecture. Never expand a district or write through a SKIP
outside a room. No runtime access to an old or current world is needed here.
"""
import numpy as np

SKIP=65535


def erase(s,kinds):
    labels={i for name,i in s.art.table.items() if name.split("[",1)[0] in kinds}
    if labels:s.data[np.isin(s.data,list(labels))]=SKIP


def hull(s,number):
    # The three decks rise in steps. Their lower shells close toward the waterline,
    # within the covered silhouette, with a separate sheer stripe on each side.
    x,y,z,X,Y,Z=s.bounds
    assert X-x==Z-z==22
    a,c=x+11,z+11
    deck=(66,69,72)[number]
    materials={i for key,i in s.art.table.items() if key.split("[",1)[0]
               in {"dark_oak_planks","spruce_planks","spruce_stairs","red_wool","yellow_terracotta"}}
    mask=np.isin(s.data[deck-y-1],list(materials))
    for dz in range(-11,12):
        xs=np.flatnonzero(mask[dz+11])
        if xs.size<4:continue
        width=min(int(xs[-1]-11),int(11-xs[0]))
        for level in range(60,deck-1):
            span=max(1,width-1-(deck-3-level)//2)
            for dx in range(-span,span+1):
                color="dark_oak_planks"
                if abs(dx)==span:
                    if level==deck-3:color="waxed_cut_copper"
                    elif level==63:color="red_terracotta"
                    elif level==deck-4 and dz%4==0:color="ochre_froglight"
                    elif dz%4==1:color="stripped_spruce_log"
                s.at(a+dx,level,c+dz,color)
    # Transom lanterns hang outside the playable floor, never at a wave anchor.
    if number==2:
        for dx in (-5,5):
            s.at(a+dx,deck-5,c+10,"waxed_cut_copper")
            s.at(a+dx,deck-4,c+10,"ochre_froglight")
            s.at(a+dx,deck-3,c+10,"dark_oak_slab")


def court(s):
    x,y,z,X,Y,Z=s.bounds
    assert (x,z,X,Z)==(23,669,80,711)
    # Raised slabs in the legacy lake came with a full slice of standing water
    # one metre above the new sea. Preserve only the original walkway and markers.
    erase(s,{"water","kelp","kelp_plant","seagrass","tall_seagrass","air"})
    platform=s.data[63-y]!=SKIP
    for k,i in zip(*np.nonzero(platform)):
        a,c=int(i)+x,int(k)+z
        s.at(a,62,c,"prismarine_bricks" if (i+k)%3 else "dark_prismarine")
        if i%4==0 and k%4==0:s.fill(a,54,c,a,61,c,"cut_sandstone")
    # Each parapet sits outside the 8-block play radius. No changes to the
    # 527 original surface blocks, player arrival, sightlines between pads or loot.
    centers=[(39,694),(53,684),(65,700)]
    def pier(u,v,h):
        if any((u-a)**2+(v-b)**2<=8**2 for a,b in centers):
            raise ValueError("pier inside court")
        if platform[v-z,u-x]:raise ValueError("pier would replace original walkway")
        s.fill(u,56,v,u,62,v,"dark_prismarine")
        s.at(u,63,v,"prismarine_bricks")
        if h>0:
            s.fill(u,64,v,u,63+h,v,"cut_sandstone")
            s.at(u,64,v,"chiseled_sandstone")
            s.at(u,63+h,v,"chiseled_sandstone")
    def side(cx,cz,dx,dz,n,depth):
        return cx+dx*depth-dz*n,cz+dz*depth+dx*n
    for i,((cx,cz),(dx,dz)) in enumerate(zip(centers,[(-1,0),(0,-1),(1,0)])):
        for lane in range(-7,8):
            for depth in (9,10,11):
                a,c=side(cx,cz,dx,dz,lane,depth)
                # Worn colonnade at the first pier, a full gateway behind
                # the second arena and a sun disc over the third.
                if i==0 and lane in (-7,-6,3,7) and depth==11:continue
                pier(a,c,1 if depth==10 else 0)
        for lane in (-6,-2,2,6):
            height=(4,7,3,5)[(lane+6)//4] if i==0 else (8 if i==1 else 10)
            for d in (9,10,11):
                for u in (-1,0,1):
                    if u and d!=10:continue
                    a,c=side(cx,cz,dx,dz,lane+u,d)
                    pier(a,c,height)
                    s.at(a,65,c,"orange_terracotta")
                    s.at(a,62+height,c,"prismarine_bricks")
                    s.at(a,64+height,c,"smooth_sandstone")
                    if d==9:s.at(a,63+height,c,"sea_lantern")
        if i:
            base=72 if i==1 else 74
            for lane in range(-7,8):
                for d in (9,10,11):
                    a,c=side(cx,cz,dx,dz,lane,d)
                    s.at(a,base,c,"cut_sandstone")
                    s.at(a,base+1,c,"waxed_cut_copper" if lane%2 else "chiseled_sandstone")
                    s.at(a,base+2,c,"dark_prismarine_slab")
                if abs(lane)<5:
                    a,c=side(cx,cz,dx,dz,lane,10)
                    s.fill(a,base+2,c,a,base+4-abs(lane)//2,c,"cut_sandstone")
                    if i==2:
                        for h in range(-3,4):
                            r=lane*lane+h*h
                            if 8<=r<=12:s.at(a,base+4+h,c,"yellow_terracotta")
                            elif r<=6:s.at(a,base+4+h,c,"ochre_froglight" if r>2 else "waxed_cut_copper")
    # Gate-side lamps work as a visual compass on the original lattice.
    for a,b in ((29,687),(48,675),(58,675),(74,692),(74,708)):
        pier(a,b,3)
        s.at(a,67,b,"sea_lantern")
        s.at(a,68,b,"cut_sandstone_slab")


def fit(art):
    decks=count=0
    for s in art.zones:
        x,y,z,X,Y,Z=s.bounds
        if s.label=="sunken_dynasty" and X-x>16:
            court(s)
            count+=1
        elif s.label=="corsair_cove" and X-x!=16:
            erase(s,{"grass_block","dirt","coarse_dirt","rooted_dirt","sand","sandstone","stone",
                     "clay","gravel","short_grass","tall_grass","lapis_ore","coal_ore","iron_ore","copper_ore",
                     "tall_seagrass","seagrass","kelp","kelp_plant","water"})
            if X-x==22:
                hull(s,decks)
                decks+=1
        elif s.label=="void_citadel" and X-x==22:
            erase(s,{"water","kelp","kelp_plant","seagrass","tall_seagrass"})
    if (decks,count)!=(3,1):raise ValueError("unexpected number of maritime rooms")
