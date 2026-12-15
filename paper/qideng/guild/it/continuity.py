"""Static data checks independent of server callbacks. Run without a server or player accounts."""
from collections import Counter
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parents[1]/"src/main/resources"


def rows(name):
    for line in (ROOT/name).read_text("utf8").splitlines():
        if line and line[0]!="#":
            yield line.split("|")


def proof():
    crafts={row[0]:row[1:] for row in rows("trades.tsv")}
    tail={row[0]:row[1:] for row in rows("aftermath.txt")}
    actors=set(crafts)|{"alia","qiyue"}
    sites={s["id"]:s for s in json.loads((ROOT/"expeditions.json").read_text("utf8"))["sites"]}
    lead={"r01","r02","r05","r09","mia","suli"}
    routes={}
    titles=set()
    for raw in rows("chronicles.txt"):
        if raw[0].startswith("@"):
            did=raw[0][1:]
            assert did not in routes and raw[1] not in titles
            assert len(raw)==7 and all(raw) and raw[3]!=raw[4]
            titles.add(raw[1])
            routes[did]=[]
            continue
        track,kind,ref,size,line=raw
        actor,_,item=ref.partition(":")
        assert 0<int(size)<=64 and 0<len(line)<=92
        if kind in ("give","talk","dawn","night"):
            assert actor in actors and bool(item)==(kind=="give"),raw
        elif kind in ("clear","floor","gate"):
            assert actor in sites
            if kind=="floor":
                assert actor=="trial" and int(size)<=15 and int(size)!=7
        else:
            assert kind in ("fish","craft")
        routes[did].append((track,kind,actor,size,item))
    assert routes.keys()==tail.keys()==crafts.keys() and len(routes)==40
    paths=set()
    follow=set()
    for did,script in routes.items():
        a,x,b,y,last=tail[did]
        assert {a,b}<actors and len({a,b,did})==3 and 0<len(last)<=92
        assert x!=y and x not in follow and y not in follow
        follow.update([x,y])
        assert (did in lead)==any(n[0] in ("1","2") for n in script)
        for mem in (("1","2") if did in lead else ("0",)):
            for choice in ("A","B"):
                selected=tuple(n[1:] for n in script if n[0] in ("=",mem,choice))
                assert len(selected)>=4 and selected[-1][1]==did and selected[-1][0] in ("talk","give"),did
                assert any(n[0] in ("talk","give","night","dawn") and n[1]!=did for n in selected)
                assert selected not in paths,(did,selected)
                paths.add(selected)
    assert len(paths)==92 and len(follow)==80
    print("PASS",len(routes),"residents",len(paths),"distinct paths",dict(sorted(Counter(map(len,paths)).items())),len(follow),"authored outcomes")


if __name__=="__main__":proof()
