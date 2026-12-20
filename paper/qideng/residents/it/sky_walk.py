"""Observe actual mannequin paths, title following and interruption on a disposable island."""
import math,re,sys,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from market_walk import many,pos,t,yard
import island
from island import sky

def track(lab,keys,seconds):
    tracks={key:[] for key in keys}
    ids={key:t._single(lab,"qd_sky_"+key) for key in keys}
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        for key in keys:
            point=pos(lab,"qd_sky_"+key)
            tracks[key].append(point)
        time.sleep(.26)
    for key,rows in tracks.items():
        a,b,c=zip(*rows)
        span=max(a)-min(a),max(c)-min(c)
        print("SKY",key,span,rows[::9],flush=True)
        assert max(span)>.75 and min(span)>.36,(key,span,rows[::6])
        assert max(b)-min(b)<.11
        assert max(math.dist(p,q) for p,q in zip(rows,rows[1:]))<2.75
        assert ids[key]==t._single(lab,"qd_sky_"+key)
        label=pos(lab,"qd_banner_"+key)
        x,y,z=pos(lab,"qd_sky_"+key)
        assert math.dist(label,(x,y+2.15,z))<.65,(x,y,z,label)

def run(lab,udp):
    try:
        with lab.run():
            p,v=t.enter(lab)
            with sky._observe(lab,p) as (wire,_):
                wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
                wire.arrive(lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
                state=yard.send(lab,"sky status","patrol=")
                print(state,flush=True)
                assert "npcs=6 pedestals=4 actors=24" in state and int(re.search(r"desk=(\d+)",state)[1])>20
                track(lab,["linxi"],29)
                sky._warp(lab,wire,11,"林汐",(.5,97.,99.5))
                p.command("sky talk 林汐 你是谁")
                p.wait("【林汐】",10)
                rows=many(lab,["qd_sky_linxi"],7)["qd_sky_linxi"]
                assert max(math.dist(q,rows[0]) for q in rows)<.09,rows
                print("PASS guest conversation pauses the same person",flush=True)
                sky._warp(lab,wire,20,"薇拉",(-10.5,97.,15.5))
                sky._warp(lab,wire,14,"米娅",(9.5,97.,29.5))
                track(lab,["suli","mia","vera","allen","barton"],35)
                print(yard.send(lab,"sky status","patrol="),flush=True)
            p.check();p.close();lab.peers.remove(p)
            yard.send(lab,"list","There are 0 of a max")
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":run(*t.prepare(yard.base.options()))
