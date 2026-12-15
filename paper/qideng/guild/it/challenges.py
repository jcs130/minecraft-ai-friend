"""High-grade prerequisites are pre-seeded in a new, disposable database only. No online rank command."""
from rotation import *
import hashlib
from worksite import hold
from village import _varint
import uuid


def advanced(run):
    args=yard.base.options()
    lab,udp=prepare(args)
    try:
        path=lab.home/"plugins/QidengGuild/guild.sqlite"
        if not (lab.home.name.startswith("qd-") and lab.home.resolve().parent==args.cache.resolve()
                and path.resolve().is_relative_to(lab.home.resolve()) and not path.exists()):
            raise ValueError("only a new standalone fixture is supported")
        actor=uuid.UUID(bytes=hashlib.md5(b"OfflinePlayer:QdCity").digest(),version=3)
        path.touch(exist_ok=False)
        with sqlite3.connect(path) as db:
            db.execute("create table guild_v1(actor text primary key,data text not null)")
            db.execute("insert into guild_v1 values(?,?)",(str(actor),json.dumps(dict(grade=12,fame=150,towerHigh=6))))
        db.close()
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            assert len(saved(lab))==1
            artificial(lab)
            run(lab,p,v)
            depart(lab,p,0)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


def leave(lab,v,page):
    press(v,page,"离开本次")
    press(v,v.page("收队"),"确认离队")
    expect(lab,runs=0,members=0,mobs=0,tickets=0)


def reach(lab,p,v,cap):
    site=SITES[0]
    press(v,open_station(lab,p,v,site),"独自出发")
    for i in range(1,cap+1):
        if i==7:
            page=v.page("灯火驿站")
        else:
            room(lab,site,0,i)
            page=menu(v,"同行","trial")
        if i==cap:
            return page
        press(v,page,"继续前行")


def rest(lab,p,v):
    pick(v,"试炼","星光深径")
    press(v,open_station(lab,p,v,SITES[0]),"改从驿站")
    press(v,v.page("改从一层"),"独自出发")
    page=v.page("灯火驿站")
    assert field(lab,0)["job"]=="trial_seven"
    leave(lab,v,page)
    page=reach(lab,p,v,7)
    assert field(lab,1)["job"]=="trial_seven"
    leave(lab,v,page)
    settle(lab,p,v)
    print("PASS saved 7 start ignored, 6 clears plus arrival recognized once",flush=True)
    claim=pick(v,"筹备","宝箱整理师")
    press(v,claim,"领取试炼物资")
    box=v.page("个人箱")
    for i in range(3):
        assert "✦" in str(box["actions"])
        options=[a["label"] for a in box["actions"] if "✦" in str(a["label"])]
        item=re.search(r"✦ ([^×]+)",str(options[0]))[1]
        press(v,box,item)
        box=v.page("个人箱")
        if i<2:assert field(lab,0)["points"]==i+1
    field(lab,1)
    settle(lab,p,v)
    assert saved(lab)[0]["repeat"]=={"trial_seven":1,"treasure_keeper":1}
    print("PASS three marked supplies, no generic rewards used as proof",flush=True)
    pick(v,"试炼","洞窟讨伐")
    expeditions.run(lab,p,v,SITES[0],0,2)
    field(lab,1)
    settle(lab,p,v)
    print("PASS cumulative defend total 3 then 4 covers five",flush=True)


def witches(lab,p,v):
    pick(v,"试炼","药婆克星",later=True)
    page=reach(lab,p,v,12)
    field(lab,1)
    leave(lab,v,page)
    settle(lab,p,v)
    assert saved(lab)[0]["repeat"]=={"witch_hunter":1}
    print("PASS three witches observed by type in normal rooms 6/9/12",flush=True)


def little(lab,p,v):
    pick(v,"筹备","轻装远行")
    kinds="stone glass dirt stick coal bread poppy sugar cobblestone sand gravel".split()
    for kind in kinds:give(lab,kind,1)
    expeditions.run(lab,p,v,SITES[0],0,2)
    assert field(lab,0)["job"]=="light_pack"
    yard.send(lab,"clear QdCity gravel 1","Removed")
    expeditions.run(lab,p,v,SITES[0],0,2)
    field(lab,1)
    settle(lab,p,v)
    print("PASS 11 occupied positions refused, 10 accepted",flush=True)
    pick(v,"自律","朴素远征")
    yard.send(lab,"item replace entity QdCity weapon.offhand with minecraft:iron_axe","Replaced|Set")
    expeditions.run(lab,p,v,SITES[0],0,2)
    assert field(lab,0)["job"]=="stone_only"
    yard.send(lab,"item replace entity QdCity weapon.offhand with minecraft:stone_axe","Replaced|Set")
    expeditions.run(lab,p,v,SITES[0],0,2)
    field(lab,1)
    settle(lab,p,v)
    print("PASS off-hand eligibility checked at settlement",flush=True)


def reset(v):
    panel=current(v)
    assert "条件已失效" in str(panel["body"])
    press(v,panel,"退单")
    press(v,v.page("确认退回"),"确认退回")
    v.page("旧城手帖")


def vow(lab,p,v):
    travel(lab,p.name,(-44,75,-14))
    pick(v,"自律","斋戒试炼")
    hold(lab,"golden_apple")
    p._guard()
    p._send(0x43,_varint(0)+_varint(2)+struct.pack(">ff",0.,0.))
    time.sleep(2.2)
    assert amount(lab,"golden_apple")==0
    assert field(lab,0)["broken"]
    reset(v)
    pick(v,"自律","斋戒试炼")
    assert not field(lab,0)["broken"]
    expeditions.run(lab,p,v,SITES[0],0,3)
    field(lab,1)
    settle(lab,p,v)
    print("PASS consumed a golden apple, blocked old ticket, new attempt cleared",flush=True)
    pick(v,"自律","无瑕之径")
    assert lab.home.name.startswith("qd-") and p.name=="QdCity"
    yard.send(lab,"kill QdCity","Killed|died|was slain")
    u=inspect(lab,lambda rows:rows[0]["field"]["broken"])
    p._guard()
    p._send(0x0c,bytes(1))
    time.sleep(2.5)
    p._send(0x2c)
    p._send(0x0d)
    artificial(lab)
    reset(v)
    pick(v,"自律","无瑕之径")
    expeditions.run(lab,p,v,SITES[0],0,3)
    field(lab,1)
    settle(lab,p,v)
    assert saved(lab)[0]["repeat"]=={"fasting":1,"flawless":1}
    print("PASS death invalidated only the signed attempt, respawn and retry",flush=True)


def oracle(lab,p,v):
    # A controlled straight walking lane in the test world only.
    travel(lab,p.name,(-44,75,-14))
    flat(lab,"overworld",-252,-15,-44,75,2)
    pick(v,"解谜","神谕问路")
    assert not field(lab,0)["anchored"]
    press(v,current(v),"向女神问路")
    v.page("看看还有多远")
    line(p,(-44,75,-14),(-236,75,-14))
    assert field(lab,0)["anchored"]
    line(p,(-236,75,-14),(-249,75,-14))
    field(lab,1)
    settle(lab,p,v)
    yard.send(lab,"forceload remove all","Unmarked|Removed")
    print("PASS prayer at the desk and 205 real westward blocks, no credit at 192",flush=True)


if __name__=="__main__":
    option=sys.argv.pop() if sys.argv[-1] in ("--witches","--pack","--vow","--oracle") else ""
    advanced({"":rest,"--witches":witches,"--pack":little,"--vow":vow,"--oracle":oracle}[option])
