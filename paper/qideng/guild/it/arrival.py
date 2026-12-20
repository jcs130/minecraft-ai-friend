"""Verified first arrival, authentic clicks at the camp and inside the tower."""
from expeditions import (prepare, loaded, yard, t, time, travel, use, press, menu,
                         expect, open_station, artificial, room, depart, SITES)
from homestead import touch, close


def welcome(lab,p,v):
    lab.send("time set 2000")
    t._move(lab,"4.5 71 7.5 180 0")
    t._settled(lab,0,False)
    p.wait("初到云津里",12)
    yard.send(lab,"clear QdCity minecraft:baked_potato 0","Found 6 matching")
    yard.send(lab,"execute at @e[tag=qd_resident_r01,limit=1] run tp QdCity ~ ~ ~1.3 0 -60","Teleported QdCity")
    time.sleep(.4)
    p.say("木槿，你好")
    p.wait("问候街坊",10)
    assert v.pages.empty()
    print("PASS introduction, starter kit and natural greeting before choosing home",flush=True)


def camp(lab,p,v):
    first=menu(v,"个人箱","box")
    assert "暂无待领物品" in str(first) and "背包满" not in str(first)
    travel(lab,p.name,(-801,72,-741))
    p.wait("选择独行或组队",10)
    time.sleep(1)
    yard.send(lab,"execute at QdCity if entity @e[tag=qd_camp_guide,distance=..12]","Test passed")
    travel(lab,p.name,(-805,72,-741))
    v.window.menu=None
    touch(v,-806,72,-741,5)
    time.sleep(.6)
    assert v.pages.empty() and v.window.menu is not None,"expected native chest"
    close(v)
    travel(lab,p.name,(-784,71,-785))
    time.sleep(1)
    touch(v,-783,71,-785,4)
    p.wait("这是场景陈设",8)
    assert v.pages.empty() and v.window.menu is None
    print("PASS no guild popup, labelled entry, native chest, scenic prop and empty pocket",flush=True)
    travel(lab,p.name,(-790,71,-771))
    for _ in range(25):
        if "CAMP edges north=13 south=66" in (lab.home/"logs/latest.log").read_text("utf8"):break
        time.sleep(.5)
    else:raise AssertionError("camp edges")
    print("PASS both camp edges",flush=True)


def tower(lab,p,v):
    trial=SITES[0]
    def key(stage,exit,title):
        r=trial["rooms"][stage-1]
        x,y,z=r["center"]
        at=(x+(5-r["radius"] if exit else r["radius"]-3),y,z-r["radius"]+3)
        travel(lab,p.name,(at[0],y,at[2]+1))
        return use(v,at,title)
    press(v,open_station(lab,p,v,trial),"独自出发")
    room(lab,trial,0,1)
    press(v,key(1,True,"离队确认"),"留下")
    press(v,key(1,False,"继续前行"),"继续前行")
    room(lab,trial,0,2)
    press(v,key(2,True,"离队确认"),"确认离队")
    expect(lab,runs=0,members=0,mobs=0,tickets=0)
    print("PASS red stay, green continue and red confirmed exit",flush=True)


def main():
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            artificial(lab)
            welcome(lab,p,v)
            camp(lab,p,v)
            tower(lab,p,v)
            depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)


if __name__=="__main__":main()
