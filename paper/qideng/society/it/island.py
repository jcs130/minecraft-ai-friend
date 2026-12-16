"""Private sky conversations, gestures, mail and reboot. Fresh 127.0.0.1 Paper only."""
from pathlib import Path
import re
import sqlite3
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as t
import sky_check as sky
from village import yard

ROLES = (
    (13,"苏璃",(-9.5,97.,29.5),"tea","suli","米娅"),
    (14,"米娅",(9.5,97.,29.5),"commissions","mia","苏璃"),
    (20,"薇拉",(-10.5,97.,15.5),"profile","vera","林汐"),
    (11,"林汐",(.5,97.,99.5),"warp","linxi","薇拉"),
    (12,"巴顿",(9.5,97.,16.5),"forge","barton","艾伦"),
    (15,"艾伦",(28.5,97.,3.),"arena","allen","巴顿"),
)


def expect(lab, before, role, service, p, marker="", local=True):
    parts=(f"【{role}】", marker, "/sky "+service)
    p.wait(re.compile(r"(?s)\A"+"".join(f"(?=.*{re.escape(s)})" for s in parts)),11)
    state=t.stats(lab)
    assert state["islandTurns"]==before["islandTurns"]+1 and not state["islandPending"]
    if t.LOCAL and local:
        assert state["islandLocal"]==before["islandLocal"]+1,(role,state)
    print("PASS",role,service,"turn",state["islandTurns"],"local",state["islandLocal"],flush=True)
    return state


def diary(lab, deleted=False):
    file=lab.home / "plugins/QidengSociety/diary.sqlite"
    with sqlite3.connect(file.resolve().as_uri()+"?mode=ro",uri=True) as db:
        assert db.execute("pragma quick_check").fetchone()==("ok",)
        rows=db.execute("select actor,peer,interest,topic,visits from bonds").fetchall()
    records=[r[2] for r in rows if r[0]=="suli" and r[1].startswith("p:")]
    assert sorted(records)==(["红色"] if deleted else ["红色","蓝色"])
    assert not any(r[2] for r in rows if r[1].startswith("a:"))
    assert {("mia","a:suli"),("suli","a:mia")} <= {(a,p) for a,p,*_ in rows}
    assert "我喜欢" not in str(rows)
    print("PASS durable diary, no copied preference in letters, first memory deleted",deleted,flush=True)


def town(lab, p, view, q, other):
    with sky._observe(lab,p) as (wire,_):
        wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
        wire.arrive(lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
        t.cmd(p,"浮空岛")
        page=view.page("浮空岛")
        assert all(name in str(page) for _,name,*_ in ROLES)
        assert t.stats(lab)["island"]==6
        for slot,name,pos,service,key,friend in ROLES:
            sky._warp(lab,wire,slot,name,pos)
            t.cmd(p,"near")
            bio=view.page(name)
            assert "words" in str(bio["inputs"]) and friend in str(bio)
            before=t.stats(lab)
            if key=="suli":
                view.talk(bio,"我喜欢蓝色，愿意讲一段旧事吗")
                expect(lab,before,name,service,p)
                t.cmd(p,"memory 苏璃","对方喜欢蓝色")
                view.talk(bio,"我喜欢白色")
                time.sleep(.8)
                assert t.stats(lab)["islandTurns"]==before["islandTurns"]+1
                # A second authenticated guest is independently bound to the same actual NPC.
                yard.send(lab,"execute at QdCity run tp QdOther ~ ~ ~","Teleported QdOther",20)
                time.sleep(.8)
                q._send(0x2C)
                t.cmd(q,"memory 苏璃","还没有交往记录")
                before=t.stats(lab)
                t.cmd(q,"talk 苏璃 我喜欢红色。")
                expect(lab,before,name,service,q)
                t.cmd(q,"memory 苏璃","对方喜欢红色")
                t.cmd(p,"memory 苏璃","对方喜欢蓝色")
                sky._answer(p,"苏璃","茶点","十枚灯币的云雾红茶","tea")
                print("PASS one real role, two visitors and the authoritative tea price",flush=True)
                t.cmd(p,"苏璃")
                page=view.page("苏璃")
                view.choose(page,"指指米娅的位置")
                p.wait("苏璃指向米娅",10)
                assert t.stats(lab)["directions"]==1
                t.cmd(p,"苏璃")
                view.choose(view.page("苏璃"),"请给米娅捎信")
                p.wait("信里只聊他们自己的近况")
                p.wait("〔云笺〕",14)
                p.wait("〔回笺〕",4)
                mail=t.stats(lab)
                assert mail["islandLetters"]==1 and mail["mailLocal"]==0,mail
                t.cmd(q,"news")
                text=str(other.page("灯河镇报"))
                assert "苏璃" in text and "米娅" in text and "互通书信" in text
                assert all(word not in text for word in ("蓝色","红色","喜欢","QdCity","QdOther"))
                print("PASS real gesture and two-sided correspondence, no private preference in gazette",flush=True)
            else:
                view.talk(bio,"能讲一段你的故事吗")
                expect(lab,before,name,service,p)
                t.cmd(p,"memory "+name,"见过1回")
        # Cancel before the answer can be emitted. A model-free reply can arrive within one tick.
        # The travel observer paces two slash commands 1.25 s apart, by which time
        # a local reply is often complete. Submit via the actual book, then return.
        t.cmd(p,"艾伦")
        bio=view.page("艾伦")
        time.sleep(1.3)
        before=t.stats(lab)
        view.talk(bio,"我喜欢绿色")
        if t.LOCAL:
            # Dialog callbacks run on the next tick. Confirm a real pending turn first.
            for _ in range(12):
                state=t.stats(lab)
                if state["islandPending"]==1: break
                time.sleep(.025)
            assert state["islandPending"]==1 and state["islandTurns"]==before["islandTurns"],state
        wire.arrive(lab,"sky back",sky.HOME,sky.DEPARTURE)
        time.sleep(1.5)
        assert t.stats(lab)["islandPending"]==0
        if t.LOCAL:
            t.until(lab,lambda x:x["islandDropped"]>before["islandDropped"],"discarded stale answer",10)
            assert t.stats(lab)["islandTurns"]==before["islandTurns"]
        count=t.stats(lab)["islandTurns"]
        t.cmd(p,"talk 苏璃 测试","找苏璃吧。走近些")
        assert t.stats(lab)["islandTurns"]==count
        print("PASS left dimension, invalidated pending speech and blocked remote questions",flush=True)

def revisit(lab, p, view):
    with sky._observe(lab,p) as (wire,_):
        wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
        wire.arrive(lab,"sky",sky.SKY,sky.PLAZA)
        sky._warp(lab,wire,13,"苏璃",ROLES[0][2])
        t.cmd(p,"memory 苏璃","对方喜欢蓝色")
        before=t.stats(lab)
        t.cmd(p,"talk 苏璃 还记得我喜欢什么颜色吗")
        expect(lab,before,"苏璃","tea",p,"蓝色")
        time.sleep(.6)
        sky._answer(p,"苏璃","还记得上次吗","上回聊的是茶点","tea")
        t.cmd(p,"forget 苏璃")
        page=view.page("清除居民记忆")
        view.choose(page,"确认清除")
        p.wait("已清除苏璃对你的交往记录")
        t.cmd(p,"memory 苏璃","还没有交往记录")
        t.cmd(p,"memory 米娅","见过1回")
        wire.arrive(lab,"sky back",sky.HOME,sky.DEPARTURE)
        print("PASS same person after reboot, prior service, per-actor forget",flush=True)


def main():
    from correspondence import depart
    args=yard.base.options()
    lab,udp=t.prepare(args,t.LOCAL,300,True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p,view=t.enter(lab)
            q,other=t.enter(lab,"QdOther",2)
            try:
                town(lab,p,view,q,other)
            finally:
                depart(lab,q,1)
                yard.detach(lab,p)
                yard.send(lab,"save-all flush","Saved the game",40)
        diary(lab)
        with lab.run():
            p,view=t.enter(lab,again=True)
            try:
                revisit(lab,p,view)
            finally:
                yard.detach(lab,p)
                yard.send(lab,"save-all flush","Saved the game",40)
        diary(lab,True)
        t.clean(lab)
        print("PASS six companionable island roles",lab.home.name,flush=True)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
