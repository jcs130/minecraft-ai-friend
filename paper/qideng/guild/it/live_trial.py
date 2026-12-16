"""First three normal floors with AI enabled and actual 777 input in an isolated Paper lab.

The console provides an ordinary unenchanted kit and observes the synthetic floor. No damage
commands, AI changes, effects, progress edits, operator identity or survival-mode changes.
The lightweight protocol driver is not a vanilla physics or reaction-time benchmark.
"""
import heapq
import math
import re
import struct
import sys
import time
import uuid

from expeditions import SITES, depart, expect, loaded, open_station, prepare, press, saved, stats, t, yard
from party import health, hit
from village import _varint
from west_walk import RouteView, arrival, pos, turn

NEAREST="execute at QdCity run data get entity @e[tag=qd_guild_wave,distance=..16,sort=nearest,limit=1] "


def nearest(lab):
    line=yard.send(lab,NEAREST+"UUID",r"entity data: \[I;|No entity|No targets")
    if "entity data" not in line:return
    fields=re.search(r"\[I; (.*?)\]",line)[1].split(",")
    uid=uuid.UUID(bytes=struct.pack(">4i",*map(int,fields)))
    row=yard.send(lab,"data get entity "+str(uid)+" Pos",r"entity data: \[|No entity|No targets")
    if "entity data" not in row:return
    return uid,tuple(float(x.strip().rstrip("d")) for x in re.search(r"entity data: \[(.*?)\]",row)[1].split(","))


def gear(lab,p):
    p._guard()
    if not lab.home.name.startswith("qd-") or p.name!="QdCity":raise ValueError("fixture only")
    for slot,kind in (("armor.head","helmet"),("armor.chest","chestplate"),("armor.legs","leggings"),
                      ("armor.feet","boots"),("hotbar.0","sword")):
        yard.send(lab,"item replace entity QdCity "+slot+" with diamond_"+kind,"Replaced|Set|replaced")
    yard.send(lab,"item replace entity QdCity hotbar.1 with cooked_beef 3","Replaced|Set|replaced")
    p._send(0x36,struct.pack(">h",0))
    time.sleep(.42)


def hunger(lab):
    line=yard.send(lab,"data get entity QdCity foodLevel","following entity data:")
    return int(re.search(r"entity data: (\d+)",line)[1])


def meal(lab,p,n):
    # The same ten seconds as a normal player. No hunger or health mutation.
    before=hunger(lab)
    if before==20:
        print("PASS no meal while full",n,flush=True)
        return
    p._guard()
    p._send(0x36,struct.pack(">h",1))
    time.sleep(.28)
    p._send(0x43,bytes(1)+_varint(120+2*n)+struct.pack(">ff",0.,0.))
    time.sleep(2.2)
    p._send(0x29,_varint(6)+bytes(9)+_varint(121+2*n))
    p._send(0x36,struct.pack(">h",0))
    after=hunger(lab)
    assert after>before,(before,after)
    print("PASS intermission meal",n,before,"to",after,flush=True)


# Relative to the centre of the three original rooms. Each has four pillars
# and a chest in the northwest. This describes the lab driver, never a world edit.
COVER=((-8,-8),(-8,8),(8,-8),(8,8),(-9,-9))


def around(x,z,tx,tz,n):
    cx,_,cz=SITES[0]["rooms"][n-1]["center"]
    blocks=[(cx+.5+i,cz+.5+j) for i,j in COVER]
    start=x,z
    goal=tx,tz

    def visible(a,b):
        # The player is .6 blocks wide. Knockback and a chest's smaller
        # collision shape can put its feet a little inside the padded box.
        for i,j in blocks:
            enter,leave=0.,1.
            for k,mid in enumerate((i,j)):
                d=b[k]-a[k]
                if abs(d)<1e-8:
                    if abs(a[k]-mid)>=.8-1e-6:break
                else:
                    lo,hi=sorted(((mid-.8+1e-6-a[k])/d,(mid+.8-1e-6-a[k])/d))
                    enter,leave=max(enter,lo),min(leave,hi)
                if enter>=leave:break
            else:
                if enter>0 or leave>=1 or math.dist(b,(i,j))<=math.dist(a,(i,j)):
                    return False
        return True

    if visible(start,goal):return goal
    nodes={goal}
    for i,j in blocks:
        for dx in (-1,1):
            for dz in (-1,1):
                point=i+dx,j+dz
                if all(max(abs(u-point[0]),abs(v-point[1]))>.8 for u,v in blocks):
                    nodes.add(point)
    steps=[(0,start,start)]
    while steps:
        cost,at,first=heapq.heappop(steps)
        if at==goal:return first
        if at!=start and at not in nodes:continue
        nodes.discard(at)
        for point in nodes:
            if visible(at,point):
                heapq.heappush(steps,(cost+math.dist(at,point),point,point if at==start else first))
    return start


def floor(lab,p,v,n):
    expected=(3,4,4)[n-1]
    expect(lab,runs=1,mobs=expected,members=1)
    p.wait(SITES[0]["rooms"][n-1]["tip"])
    since=time.monotonic()
    stride=.18
    start=health(lab,"QdCity")
    attempts=0
    print("START floor",n,"hp",start,"guards",expected,flush=True)
    while time.monotonic()-since<110:
        p.check()
        # An empty subselector in an 'execute at' chain has no console output.
        active=stats(lab)
        assert active["runs"]==1 and active["members"]==1,("not in trial",n,active)
        if active["mobs"]==0:break
        target=nearest(lab)
        if target is None:
            time.sleep(.22)
            continue
        uid,loc=target
        if uid not in v.window.entities:
            time.sleep(.12)
            continue
        x,y,z=pos(lab)
        dest=loc[0],loc[2]
        step_to=around(x,z,*dest,n)
        dx,dy,dz=step_to[0]-x,loc[1]-y,step_to[1]-z
        d=math.hypot(dx,dz)
        yaw=math.degrees(math.atan2(-dx,dz))
        pitch=math.degrees(math.atan2(.35-dy,max(d,.01)))
        if step_to!=dest or d>2.7:
            # Give melee guards time to run to the centre. Approach ranged guards on the same floor.
            if n<3 and time.monotonic()-since<8:
                time.sleep(.18)
                continue
            if d<.01:
                time.sleep(.12)
                continue
            end=d-2.5 if step_to==dest else d
            for step in range(1,1+min(5,math.ceil(end/stride))):
                amount=min(end,stride*step)/d
                turn(p,(x+amount*dx,y,z+amount*dz),yaw,pitch)
        else:
            p._guard()
            p._send(0x20,struct.pack(">ffB",yaw,pitch,1))
            time.sleep(.06)
            hit(v,uid)
            attempts+=1
    else:
        raise AssertionError(("trial timeout",n,attempts,health(lab,"QdCity"),stats(lab)))
    p.wait("结算 · ",6)
    end=health(lab,"QdCity")
    assert end>0 and attempts>0 and saved(lab)[0]["marks"]["trial/"+str(n)]==1
    print("PASS live floor",n,"guards",expected,"ordinary inputs",attempts,"hp",start,"to",end,flush=True)


def main():
    quick="--station" in sys.argv
    if quick:sys.argv.remove("--station")
    args=yard.base.options()
    lab,_=prepare(args)
    assert lab.home.resolve().parent==args.cache and lab.home.name.startswith("qd-")
    try:
        with lab.run():
            loaded(lab)
            p=yard.base.Citizen(lab,"QdCity")
            v=RouteView(p)
            p.start()
            p.wait("首次 /register")
            p.register()
            p.wait("验证通过",20)
            p.wait("栖灯手册")
            station=open_station(lab,p,v,SITES[0]) if quick else arrival(lab,p,v)
            assert "独自出发" in str(station)
            gear(lab,p)
            press(v,station,"独自出发")
            for n in (1,2,3):
                floor(lab,p,v,n)
                if n<3:meal(lab,p,n)
            p._send(0x36,struct.pack(">h",8))
            time.sleep(.4)
            p._send(0x29,b"\x07"+bytes(9)+b"\x02")
            press(v,v.page("行旅手册"),"任务指引")
            press(v,v.page("任务指引"),"冒险者公会")
            press(v,v.page("冒险者公会"),"回到队伍")
            press(v,v.page("同行"),"离开本次")
            press(v,v.page("收队"),"确认离队")
            expect(lab,runs=0,members=0,mobs=0,tickets=0)
            u=saved(lab)[0]
            assert u["towerHigh"]==3 and len(u["marks"])==3 and "combat_basic" in u["certificates"]
            assert math.dist(pos(lab),SITES[0]["gate"])<5
            depart(lab,p,0)
            print("PASS 3 floors, natural transitions and voluntary return; station fixture",quick,flush=True)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
