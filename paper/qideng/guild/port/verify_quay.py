"""Offline, read-only before/after check for just the new construction cells and footpaths.
Generate the chart from the matching guild jar. No account or inventory data is required.
"""
from collections import Counter
import argparse,sys,tempfile
from pathlib import Path
from survey import World
from audit import Walk

# Only the layer below the plan can contain aquatic plants. Check every construction cell as before.
SEA={"water","kelp","kelp_plant","seagrass","tall_seagrass"}

def verify(base,chart,phase,red):
    w=World(base)
    seen=set()
    columns={}
    changes=Counter()
    ready=0
    for line in chart.read_text("utf8").splitlines():
        x,y,z,n,a,b=line.split("\t")
        x,y,z,n=map(int,(x,y,z,n))
        assert -81<=x<=-18 and 63<=y<=90 and 91<=z<=159 and 0<=n<=5
        assert (x,y,z) not in seen
        seen.add((x,y,z))
        kind=(a if red else b).split("[")[0]
        name=w.block(x,y,z).split("[")[0]
        want=kind if phase>=n else "air"
        if want!=name:raise ValueError((x,y,z,want,name))
        if (x,z) not in columns:
            sea=columns[x,z]=w.block(x,62,z).split("[")[0]
            if sea not in SEA:raise ValueError(("sea",x,z,sea))
        if phase>=n:ready+=1
        changes[n]+=1
    assert [changes[i] for i in range(6)]==[949,269,711,1020,1008,809]
    paths=[]
    if phase>=0:
        walk=Walk(w)
        for n,dest in ((0,(-46,63,90)),(0,(-70,64,111)),(0,(-70,64,124)),(1,(-40,64,121)),
            (2,(-32,64,124)),(2,(-26,64,124)),(3,(-50,64,126)),(4,(-40,64,151)),
            (4,(-40,78,149)),(5,(-29,64,139)),(5,(-24,64,148))):
            if phase<n:continue
            assert walk.safe(*dest),(dest,walk.describe(dest))
            steps=walk.route((-40,64,106),dest,9)
            assert steps and steps<=120,(dest,steps)
            paths.append(steps)
    print("PASS waterline",dict(Counter(columns.values())),flush=True)
    print("PASS phase",phase,"edits",ready,"empty",len(seen)-ready,"routes",paths,flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("overworld",type=Path)
    parser.add_argument("--phase",type=int,choices=range(-1,6),required=True)
    parser.add_argument("--red",action="store_true")
    parser.add_argument("--cache",type=Path,required=True)
    args=parser.parse_args()
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"it"))
    from harbor_cases import tools
    with tempfile.TemporaryDirectory(prefix="chart-") as name:
        f=Path(name)/"chart.tsv"
        with f.open("wb") as stream:tools(args.cache,name)("Chart","dump",output=stream)
        verify(args.overworld,f,args.phase,args.red)

if __name__=="__main__":main()
