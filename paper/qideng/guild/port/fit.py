"""Survey candidates in an empty Frontier lab, without modifying its region files."""
from pathlib import Path
import sys
import re
import numpy as np
from survey import World

CANDIDATES=[[-704,-424],[648,480],[392,-696],[-390,-698],[-660,76],[-780,564],[22,-854],[-780,-796],[64,695],[751,120],[-421,686],[677,-386],[312,808],[731,-742],[-794,313],[-753,-216],[453,-863],[942,-522],[374,604],[554,960],[106,897],[-573,420],[-936,660],[-454,-878]]
USE={
    "undead_crypt":(0,"land"), "creeping_crypt":(5,"land"), "bunker":(2,"land"),
    "illager_camp":(7,"plains"), "aincrad_01":(9,"land"), "corsair_cove":(11,"water"),
    "deep_mineworks":(13,"land"), "ember_foundry":(15,"land"), "frost_keep":(19,"land"),
    "jungle_covenant":(14,"land"), "sky_watch":(20,"land"), "sunken_dynasty":(8,"water"),
    "tide_sanctum":(21,"water"), "void_citadel":(22,"water"), "winter_manor":(1,"land")
}


def survey(world,index,kind):
    X,Z=CANDIDATES[index]
    blocks=world.box([X-54,-64,Z-54,X+54,230,Z+54])
    if not blocks[0].all():
        raise ValueError("ungenerated terrain")
    names=[m.split("[")[0] for m in world.palette]
    ground=np.array([not re.fullmatch("air|cave_air|void_air|.*_leaves|.*_log|snow|.*grass|.*fern|.*flower|vine|.*_vines|dandelion|poppy|bush|leaf_litter|azalea|.*_mushroom.*|bamboo|moss_carpet|short_dry_grass",m) for m in names])
    occupied=np.array([bool(re.search("chest|barrel|spawner|brick|lectern|vault|planks|_bed$|furnace|.*_portal|.*_door|_rail|_torch",m)) for m in names])
    h=230-ground[blocks][::-1].argmax(axis=0)
    water=np.array([t=="water" for t in names])[blocks[-1-(230-h),np.arange(109)[:,None],np.arange(109)[None,:]]]
    hazards=np.any(occupied[blocks[98:]],axis=0)
    candidates=[]
    radius=24 if kind=="plains" else 11
    for i in range(25,84,2):
        for j in range(25,84,2):
            win=np.s_[i-radius:i+radius+1,j-radius:j+radius+1]
            score=water[win].mean() if kind!="water" else 1-water[win].mean()
            height=h[win]
            penalty=(height.max()-height.min())+height.std()+score*120+hazards[win].sum()*400
            candidates.append((round(float(penalty)+.003*(abs(i-54)+abs(j-54)),3),X+j-54,Z+i-54,int(np.median(height)),int(height.min()),int(height.max()),int(hazards[win].sum())))
    return min(candidates)


if __name__=="__main__":
    world=World(sys.argv[1])
    for key,(index,kind) in USE.items():
        print(key,survey(world,index,kind),flush=True)
