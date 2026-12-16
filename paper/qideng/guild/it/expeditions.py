"""Ordinary verified protocol players choose real dialogs. Synthetic damage is lab-only."""
import json
import re
import sqlite3
import struct
import sys
import time
from build_city import ROOT, prepare, loaded, t, yard
from correspondence import depart, press
from village import _varint

SITES=json.loads((ROOT/"guild/src/main/resources/expeditions.json").read_text("utf8"))["sites"]
TARGET="@e[tag=qd_guild_wave]"


def stats(lab):
    line=yard.send(lab,"qdguild","GUILD ready=true installing=false.*tickets=")
    return {k:int(v) for k,v in re.findall(r"(\w+)=(\d+)",line)}


def expect(lab,timeout=14,**wanted):
    end=time.monotonic()+timeout
    while True:
        for p in lab.peers:p.check()
        got=stats(lab)
        if all(v==got[k] for k,v in wanted.items()):return got
        if time.monotonic()>end:raise AssertionError(("guild stats",wanted,got))
        time.sleep(.18)


def saved(lab):
    path=lab.home/"plugins/QidengGuild/guild.sqlite"
    with sqlite3.connect(path.as_uri()+"?mode=ro",uri=True) as db:
        return [json.loads(row[0]) for row in db.execute("select data from guild_v1 where actor!='town'")]


def inspect(lab,predicate,seconds=8):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        rows=saved(lab)
        if predicate(rows):return rows
        time.sleep(.18)
    raise AssertionError(("expected personal guild record",len(saved(lab)),stats(lab)))


def travel(lab,name,point):
    x,y,z=point
    yard.send(lab,f"tp {name} {x+.5} {y} {z+.5}","Teleported "+name,20)
    time.sleep(.55)


def use(v,at,title,face=1):
    x,y,z=at
    v.peer._guard()
    v.sequence+=1
    pos=((x&0x3ffffff)<<38)|((z&0x3ffffff)<<12)|(y&0xfff)
    hit=struct.pack(">QBfff??",pos,face,.5,.12,.5,False,False)
    time.sleep(.32)
    v.peer._send(0x42,b"\0"+hit+_varint(v.sequence))
    return v.page(title)


def menu(v,label,args=""):
    time.sleep(.39)
    v.peer.command(("qdguild "+args).strip())
    return v.page(label)


def open_station(lab,p,v,site,d=0):
    x,y,z=site["button"]
    if site["id"]=="trial":
        z+=3*d
        travel(lab,p.name,(x+2,91,z))
    else:travel(lab,p.name,site["gate"])
    page=use(v,(x,y,z),site["name"].split("·")[0])
    if d and site["id"]!="trial":
        press(v,page,["普通","冒险","末日"][d])
        page=v.page("本次")
    return page


def fight(lab,by="QdCity"):
    # The fixture alone has a console. The tested plugin has no command to award a clear.
    if lab.home.name[:3]!="qd-" or by not in ("QdCity","QdOther"):raise ValueError("fixture only")
    yard.send(lab,f"execute as {TARGET} run damage @s 5000 minecraft:player_attack by {by}","damage|Damaged|damaged|No entity|No targets")
    time.sleep(.32)


def artificial(lab,name="QdCity"):
    for effect in ("resistance","fire_resistance","saturation"):
        yard.send(lab,"effect give "+name+" minecraft:"+effect+" infinite 5 true","Applied|Gave|already")


def room(lab,site,d,num):
    r=site["rooms"][num-1]
    one=site["id"]=="void_citadel" and num==len(site["rooms"])
    count=sum(m["count"] for m in (r["elite"] if d and r["elite"] else r["mobs"]))
    expect(lab,timeout=25,runs=1,mobs=1 if one else count)
    if one:
        fight(lab)
        expect(lab,runs=1,mobs=count)
    fight(lab)
    expect(lab,mobs=0)
    # Verify and consume the actual private settlement message before reading the next room.
    next(p for p in lab.peers if p.name=="QdCity").wait("结算 · ",10)
    key=site["id"]+"/"+str(num)
    inspect(lab,lambda users:any(u["marks"].get(key,0) for u in users))
    print("PASS room",site["id"],num,count,flush=True)


def run(lab,p,v,site,d,cap=99):
    tower=site["id"]=="trial"
    choose=open_station(lab,p,v,site,d)
    press(v,choose,"独自出发")
    for i,r in enumerate(site["rooms"],1):
        if tower and i==7:
            page=v.page("灯火驿站")
            press(v,page,"继续前行")
            print("PASS voluntary rest exit",flush=True)
            continue
        room(lab,site,d,i)
        if i==len(site["rooms"]):break
        if i>=cap:
            page=menu(v,"同行","trial")
            press(v,page,"离开本次")
            press(v,v.page("收队"),"确认离队")
            break
        if tower:
            page=menu(v,"同行","trial")
            press(v,page,"继续前行")
        else:
            travel(lab,p.name,site["rooms"][i]["center"])
    expect(lab,runs=0,members=0,mobs=0,tickets=0)
    yard.require_count(lab,TARGET,0)
    print("PASS expedition released",site["id"],flush=True)


def main():
    mode="short"
    for option in ("--all","--rotate","--reverse","--tower","--hard","--adventure","--echo"):
        if option in sys.argv:
            sys.argv.remove(option)
            mode=option[2:]
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            artificial(lab)
            page=menu(v,"冒险者公会")
            press(v,page,"远征图册")
            page=v.page("远征图册")
            assert "试炼塔" in str(page)
            if mode in ("all","rotate","reverse"):
                for i,s in enumerate(SITES[1:]):
                    run(lab,p,v,s,(i+("all","rotate","reverse").index(mode))%3)
                rows=inspect(lab,lambda r:len(r)==1 and r[0]["clears"]==15)
                assert len([key for key in rows[0]["pocket"] if key.startswith("relic:")])==15
            elif mode=="echo":
                run(lab,p,v,SITES[-2],1)
            elif mode in ("tower","adventure","hard"):
                run(lab,p,v,SITES[0],("tower","adventure","hard").index(mode))
                rows=inspect(lab,lambda r:len(r)==1 and r[0]["summits"]==1)
                assert rows[0]["towerHigh"]==15 and len(rows[0]["marks"])==14
            else:
                run(lab,p,v,SITES[0],0,2)
                page=menu(v,"个人箱","box")
                press(v,page,"铜锭")
                p.wait("已领取 铜锭")
                page=v.page("个人箱")
                assert "铜锭" not in str(page["actions"])
                count=sum(g["count"] for r in SITES[0]["rooms"][:2] for g in r["loot"] if g["kind"]=="COPPER_INGOT")
                assert f"Found {count} matching" in yard.send(lab,"clear QdCity minecraft:copper_ingot 0","Found|No items")
                print("PASS backpack copper x",count,flush=True)
            depart(lab,p,0)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
