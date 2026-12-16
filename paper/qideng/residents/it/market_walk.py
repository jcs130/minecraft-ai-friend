"""Drive three disposable market districts, real 777 login, no live world or production identities."""
import math,re,sys,time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"society/it"))
import village as t
from village import yard

def pos(lab,tag):
    lab.send("data get entity @e[tag="+tag+",limit=1] Pos")
    line=lab.wait(r"has the following entity data: \[")
    return tuple(round(float(n.strip().rstrip("d")),3) for n in re.search(r"entity data: \[(.*?)\]",line)[1].split(","))

def many(lab,tags,n):
    obs={k:[] for k in tags}
    for _ in range(n):
        for k in tags:obs[k].append(pos(lab,k))
        time.sleep(.38)
    return obs

def market(lab,style,x,y,customer):
    t._move(lab,f"{x+.5} {y} 18.5")
    t._settled(lab,x,False)
    tags=[f"qd_resident_r{4*style+j+1:02d}" for j in range(4)]
    keep={key:t._single(lab,key) for key in tags}
    # Deliberately close the former straight lane. This is a lab world, never a player build.
    if style==0:
        yard.send(lab,"setblock 4 71 9 minecraft:stone","Changed|Successfully")
    samples=many(lab,tags,23)
    for i,(key,rows) in enumerate(samples.items()):
        a,b,c=zip(*rows)
        turns=round(max(a)-min(a),1),round(max(c)-min(c),1)
        print("TRACK",key,turns,rows[::5],flush=True)
        assert max(turns)>1.1 and min(turns)>.52,(key,rows)
        assert all(abs(h-y)<.13 for h in b) and all(abs(q-x)<=8 for q in a)
        assert max(math.dist(r,s) for r,s in zip(rows,rows[1:]))<4
    lab.send("time set night")
    stops=(13,13,22,22)
    found=set()
    for _ in range(38):
        for j,key in enumerate(tags):
            if key in found:continue
            xx,_,zz=pos(lab,key)
            if abs(xx-(x+(.5+(4 if j<2 else 5)*(1 if j%2==0 else -1))))<.23 and abs(zz-(stops[j]+.5))<.25:
                found.add(key)
        if len(found)==4:break
        time.sleep(.36)
    assert len(found)==4,(style,found)
    for key in tags:assert keep[key]==t._single(lab,key)
    print("PASS original four identities reached their covered workstations",style,flush=True)
    if style==0:
        t._move(lab,"4.5 71 11.5 0 0")
        time.sleep(.7)
        customer.command("qdr talk r01 work")
        customer.wait("木槿　我把晾好的薄荷")
        paused=many(lab,[tags[0]],4)[tags[0]]
        assert max(math.dist(p,paused[0]) for p in paused)<.12,paused
        lab.send("time set day")
        assert t._position(lab,5)
        yard.send(lab,"execute if block 4 71 9 minecraft:stone","Test passed")
        print("PASS pause during conversation, return via detour, obstacle intact",flush=True)
    lab.send("time set day")

def run(lab,udp):
    try:
        with lab.run():
            p,v=t.enter(lab)
            lab.send("weather clear")
            lab.send("time set day")
            for style,x,y,_ in t.TOWNS:market(lab,style,x,y,p)
            print(yard.send(lab,"qdr status","P2 STATUS registered="),flush=True)
            p.check();p.close();lab.peers.remove(p)
            yard.send(lab,"list","There are 0 of a max")
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":run(*t.prepare(yard.base.options()))
