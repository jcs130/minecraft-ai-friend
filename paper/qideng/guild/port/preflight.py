"""Validate the destination *backup* before authorizing an import. No inventory access."""
import argparse
from collections import Counter
import gzip
import hashlib
import io
from pathlib import Path
import numpy as np
from survey import World
from audit import CATALOG

STOP={"chest","barrel","trapped_chest","ender_chest","dispenser","dropper","hopper","furnace","smoker",
      "blast_furnace","brewing_stand","decorated_pot","beacon","crafter","jukebox","lectern","spawner",
      "trial_spawner","vault","nether_portal","end_portal","end_gateway","conduit","chiseled_bookshelf",
      "jigsaw","structure_block","command_block","repeating_command_block","chain_command_block",
      "respawn_anchor","dragon_egg","beehive","bee_nest","lodestone","suspicious_gravel","suspicious_sand"}


def read(file):
    data=file.read_bytes()
    if len(data)>4_000_000:raise ValueError("oversized atlas")
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
        def num():
            return int.from_bytes(stream.read(4),"big",signed=True)
        def txt():
            n=num()
            if not 0<n<521:raise ValueError("size")
            return stream.read(n).decode("ascii")
        if stream.read(4)!=b"QDG2" or stream.read(32)!=hashlib.sha256(CATALOG.read_bytes()).digest():
            raise ValueError("mismatched rules")
        palette=[txt() for _ in range(num())]
        zones=[]
        for _ in range(num()):
            name=txt()
            x,y,z,X,Y,Z=box=[num() for _ in range(6)]
            n=(X+1-x)*(Y+1-y)*(Z+1-z)
            if not 0<n<2_000_000:raise ValueError("bounds")
            a=np.frombuffer(stream.read(n*2),dtype=">u2").reshape(Y-y+1,Z-z+1,X-x+1)
            if (a[a!=65535]>=len(palette)).any():raise ValueError("index")
            zones.append((name,box,a))
        if stream.read(1):raise ValueError("trailing bytes")
        return hashlib.sha256(data).hexdigest(),palette,zones


def check(atlas,overworld,baseline=None):
    dst=World(overworld,optional=True)
    prior=World(baseline,optional=True) if baseline is not None else None
    drift=[]
    digest,_,zones=read(atlas)
    checked=set()
    missing=set()
    conflicts=[]
    found=Counter()
    for name,(x,y,z,X,Y,Z),a in zones:
        for i in range(x//16,X//16+1):
            for j in range(z//16,Z//16+1):
                b=dst.chunk(i,j)
                ref=prior.chunk(i,j) if prior else None
                if prior and ((b is None)!=(ref is None)):
                    drift.append((name,i,j,"chunk coverage changed"))
                if b is None:
                    missing.add((i,j))
                    continue
                checked.add((i,j))
                m,n=max(i*16,x),max(j*16,z)
                u,v=min(i*16+16,X+1),min(j*16+16,Z+1)
                fields=a[:,n-z:v-z,m-x:u-x]!=65535
                original=b[y+64:Y+65,n%16:v-j*16,m%16:u-i*16]
                if ref is not None:
                    old=ref[y+64:Y+65,n%16:v-j*16,m%16:u-i*16]
                    table=np.asarray([dst.index.get(k,-1) for k in prior.palette])
                    changed=fields & (table[old]!=original)
                    for e,k,h in np.argwhere(changed)[:2]:
                        drift.append((name,m+int(h),y+int(e),n+int(k),prior.palette[old[e,k,h]],dst.palette[original[e,k,h]]))
                for block,count in zip(*np.unique(original[fields],return_counts=True),strict=True):
                    kind=dst.palette[block].split("[")[0]
                    if kind in STOP or kind.endswith(("_bed","_sign","shulker_box","_banner","_head")):
                        found[kind]+=int(count)
                        for e,k,h in np.argwhere((original==block)&fields)[:2]:
                            conflicts.append((name,kind,m+int(h),y+int(e),n+int(k)))
    print("Atlas",digest,"checked chunks",len(checked),"new chunks",len(missing),"conflicts",dict(found))
    if prior:
        print("Footprint compared with approved backup. Drift examples",len(drift))
        for item in drift[:12]:print(*item)
        if drift:raise SystemExit("Changes after the survey require a new review.")
    if conflicts:
        for item in conflicts[:15]:print(*item)
        raise SystemExit("Resolve conflicts before approving installation.")


if __name__=="__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("atlas",type=Path)
    ap.add_argument("overworld",type=Path)
    ap.add_argument("--baseline",type=Path,help="approved, older, offline overworld. Stop on any drift in masked cells")
    args=ap.parse_args()
    check(args.atlas,args.overworld,args.baseline)
