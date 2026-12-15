"""Interrupt a live, locally generated shop response by walking away or opening a trade."""
from pathlib import Path
import re
import sqlite3
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as t
import courtesy
from census import place
from village import yard


def waiting(lab):
    end=time.monotonic()+3
    while time.monotonic()<end:
        line=yard.send(lab,"trail status","FRONTIER homes=")
        if re.search(r"\blistening=1 awaiting=1\b",line):
            return
        time.sleep(.04)
    raise AssertionError("did not observe the pending turn before the answer")


def visit(lab,p,view,site,j,name,trade):
    style,x,y,_=site
    key,tag=f"s{style}{j}",f"qd_worker_{style}_{j}"
    center=f"{x+.5} {y} 18.5"
    t._move(lab,center)
    t._settled(lab,x,False)
    time.sleep(1.5)
    uid=place(lab,view,key,tag)
    t.cmd(p,"detail "+key)
    page=view.page(name)
    assert "还没聊过" in str(page)
    before=t.stats(lab,key)
    view.talk(page,"我喜欢红色。能讲讲你自己的故事吗？")
    waiting(lab)
    if trade:
        view.window.offers.clear()
        view.window.click(p,uid,False)
        assert view.window.offers.wait(2) and view.window.count>0
    else:
        t._move(lab,center)
    delay=courtesy.listening(lab,0,1.5)
    end=time.monotonic()+9
    while True:
        after=t.stats(lab,key)
        if not after["pending"]: break
        assert time.monotonic()<end
        time.sleep(.13)
    assert after["gen"]==before["gen"] and after["eid"]==before["eid"]
    assert after["shopQuestions"]==before["shopQuestions"]+1
    assert after["dropped"]==before["dropped"]+1 and after["private"]==before["private"]
    assert after["local"]>before["local"] and after["fallback"]==before["fallback"]
    if trade:
        p._send(0x13,t._varint(view.window.menu))
    t.cmd(p,"memory "+key,"还没有交往记录")
    print("PASS",key,"trade" if trade else "left","while awaiting, released in",round(delay,2),
          "s, discarded late local answer without memory",flush=True)
    time.sleep(1.8)
    assert place(lab,view,key,tag)==uid
    t.cmd(p,"detail "+key)
    page=view.page(name)
    assert "还没聊过" in str(page)
    view.talk(page,"我喜欢蓝色。能讲讲你自己的故事吗？")
    p.wait(name+"　",10)
    result=t.stats(lab,key)
    assert result["shopQuestions"]==after["shopQuestions"]+1
    assert result["private"]==after["private"]+1 and result["dropped"]==after["dropped"]
    assert result["local"]>after["local"] and result["fallback"]==after["fallback"]
    t.cmd(p,"memory "+key,"对方喜欢蓝色")
    t._move(lab,center)
    courtesy.listening(lab,0,1.5)
    print("PASS",key,"same identity, fresh question answered once",flush=True)


def main():
    if not t.LOCAL: raise SystemExit("requires --local-model with the loopback model")
    lab,udp=t.prepare(yard.base.options(),True,300,True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p,view=t.enter(lab)
            try:
                lab.send("time set 1000")
                lab.send("weather clear")
                view.pack(True)
                visit(lab,p,view,t.TOWNS[0],1,"青岚",False)
                visit(lab,p,view,t.TOWNS[1],3,"鲁本",True)
            finally:
                yard.detach(lab,p)
                yard.send(lab,"save-all flush","Saved the game",40)
        file=lab.home/"plugins/QidengSociety/diary.sqlite"
        with sqlite3.connect(file.resolve().as_uri()+"?mode=ro",uri=True) as db:
            assert db.execute("pragma quick_check").fetchone()==("ok",)
            rows=db.execute("select actor,visits,interest from bonds where peer like 'p:%' order by actor").fetchall()
            assert rows==[("s11",1,"蓝色"),("s23",1,"蓝色")]
        t.clean(lab,("我喜欢","能讲讲你自己的故事吗"))
        print("PASS two interrupted shop conversations and two durable recoveries",lab.home.name,flush=True)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
