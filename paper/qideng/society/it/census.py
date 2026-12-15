"""Ask every registered resident a private question on a new loopback Paper server."""
from pathlib import Path
import queue
import re
import sqlite3
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as t
from island import ROLES
import sky_check as sky
from village import yard
sys.path.insert(0,str(t.ROOT/"wardrobe"))
from lookbook import catalog


def place(lab,view,key,tag):
    uid=t._single(lab,tag)
    view.check_face(uid,key,True)
    # The disposable console moves just the guest to each live body. All questions
    # use the ordinary player's 777 dialog action, not a console command.
    yard.send(lab,f"execute at @e[type=minecraft:villager,tag={tag},limit=1] run tp QdCity ~ ~ ~",
              "Teleported QdCity",15)
    time.sleep(.35)
    data=t.stats(lab,key)
    assert data["actor"]==key and data["gen"]>0 and data["eid"]==view.window.entities[uid],key
    return uid


class Census:
    def __init__(self,lab,p,view):
        self.lab,self.p,self.view=lab,p,view
        self.roster={r["id"]:r for r in catalog() if r["friend"]}
        self.skins=set()
        self.choices={}
        self.adopted=set()
        self.last=0

    def ask(self,key,tag=None):
        rec=self.roster[key]
        name=rec["name"]
        on_island=tag is None
        # Respect the same per-player throttle in rules-only and loopback runs.
        time.sleep(max(0,self.last+1.9-time.monotonic()))
        if not on_island:
            uid=place(self.lab,self.view,key,tag)
            assert uid not in self.skins
            self.skins.add(uid)
        t.cmd(self.p,key)
        card=self.view.card()
        assert name in str(card["body"]) and "qideng:folio" in str(card["body"]),key
        t.cmd(self.p,"detail "+key)
        page=self.view.page(name)
        assert "words" in str(page.get("inputs")) and rec["job"] in str(page),key
        assert rec["story"] in str(page) and rec["wish"] in str(page),key
        assert "还没聊过" in str(page) and key not in self.choices,key
        before=t.stats(self.lab)
        color=("蓝色","红色","绿色","白色")[len(self.choices)%4]
        self.view.talk(page,"我喜欢"+color+"。能讲讲你自己的故事吗？")
        self.last=time.monotonic()
        marker="【"+name+"】" if on_island else name+"　"
        try:
            self.p.wait(re.compile(r"(?s)\A(?!.*(?:〔镇邮〕| 对 | 致 |〔云笺〕|〔回笺〕)).*"+re.escape(marker)),12)
        except TimeoutError as e:
            current=t.stats(self.lab,key)
            delta={k:current[k]-before[k] for k in ("local","fallback","private","dropped","pending","islandDropped")}
            position=[current.get(k) for k in ("x","y","z","gen")]
            raise AssertionError((key,position,delta)) from e
        after=t.stats(self.lab)
        count="islandTurns" if on_island else "private"
        assert after[count]==before[count]+1 and after["islandPending"]==after["pending"]==0,key
        if tag and tag.startswith("qd_worker_"):
            assert after["shopQuestions"]==before["shopQuestions"]+1,key
        if on_island:
            adopted=after["islandLocal"]==before["islandLocal"]+1
        else:
            # Conservative attribution. Never count overlapping autonomous decisions as the reply.
            adopted=after["local"]>before["local"] and after["fallback"]==before["fallback"]
        if adopted: self.adopted.add(key)
        assert not adopted or t.LOCAL
        self.choices[key]=color
        source="model" if adopted else "unconfirmed" if t.LOCAL else "rules"
        print("PASS",len(self.choices),key,name,source,flush=True)

    def correspondence(self):
        # Make retention after erasure observable even on a run with no ambient mail.
        before=t.stats(self.lab)
        t.cmd(self.p,"detail 苏璃")
        self.view.choose(self.view.page("苏璃"),"请给米娅捎信")
        self.p.wait("信里只聊他们自己的近况")
        self.p.wait("〔云笺〕苏璃写给米娅",14)
        self.p.wait("〔回笺〕米娅",4)
        after=t.stats(self.lab)
        assert after["islandLetters"]==before["islandLetters"]+1
        assert after["mailLocal"]-before["mailLocal"]==0
        assert after["islandTurns"]==before["islandTurns"]

    def visit(self):
        self.lab.send("weather clear")
        self.lab.send("time set 1000")
        for style,x,y,_ in t.TOWNS:
            t._move(self.lab,f"{x+.5} {y} 18.5")
            t._settled(self.lab,x,False)
            for j in range(4):
                key=f"r{4*style+j+1:02d}"
                self.ask(key,"qd_resident_"+key)
            for j in range(5):
                self.ask(f"s{style}{j}",f"qd_worker_{style}_{j}")
        yard.command(self.p,"go","驿站抵达 · 百工渡")
        yard.until(self.lab,yard.active,25,"real shift")
        for key in ("flag","sheep","ward","smith","armor","cleric","fletch"):
            self.ask(key,"qd_pier_"+key)
        assert len(self.skins)==34 and t.stats(self.lab)["shopQuestions"]==15
        with sky._observe(self.lab,self.p) as (wire,_):
            wire.arrive(self.lab,None,sky.HOME,sky.DEPARTURE)
            wire.arrive(self.lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
            for slot,name,pos,_,key,_ in ROLES:
                sky._warp(self.lab,wire,slot,name,pos)
                self.ask(key)
                if key=="suli": self.correspondence()
            wire.arrive(self.lab,"sky back",sky.HOME,sky.DEPARTURE)
        assert self.choices.keys()==self.roster.keys() and len(self.choices)==40
        print("PASS 40 personal replies. Confirmed local",len(self.adopted),flush=True)
        if t.LOCAL:
            missing=self.roster.keys()-self.adopted
            assert not missing,("inspect local decision or concurrent fallback",sorted(missing))

    def audit(self,cleared):
        uri=(self.lab.home/"plugins/QidengSociety/diary.sqlite").resolve().as_uri()+"?mode=ro"
        with sqlite3.connect(uri,uri=True) as db:
            assert db.execute("pragma quick_check").fetchone()==("ok",)
            rows=db.execute("select actor,peer,visits,interest from bonds where peer like 'p:%'").fetchall()
            mail=db.execute("select actor,peer from bonds where peer like 'a:%'").fetchall()
            assert not db.execute("select 1 from bonds where peer like 'a:%' and interest<>''").fetchone()
            assert "我喜欢" not in str(db.execute("select * from bonds").fetchall())
        assert {("suli","a:mia"),("mia","a:suli")}<=set(mail)
        if cleared:
            assert not rows
            assert set(mail)>=self.contacts
        else:
            assert len(rows)==40 and len({r[1] for r in rows})==1
            assert {a:c for a,_,n,c in rows if n==1}==self.choices
            self.contacts=set(mail)
            print("PASS 40 distinct player bonds after shutdown, one visit each, 4 preference values",flush=True)
        print("PASS personal rows",len(rows),"public relationships",len(mail),flush=True)

    def return_visit(self):
        p,view=t.enter(self.lab,again=True)
        try:
            # Exercise a single ordinary list command. Paper correctly throttles polling 40 commands.
            t.cmd(p,"memory","与你的往来 · 仅你可见")
            remaining=set(self.choices)
            for _ in range(100):
                try:
                    kick,text=p._events.get(timeout=5)
                except queue.Empty:
                    raise AssertionError("missing memory list footer") from None
                assert not kick
                if "清除所有居民对我的交往记录" in text:
                    break
                if "　见过" not in text: continue
                found=[key for key in remaining if self.roster[key]["name"]+"　见过1回" in text]
                assert len(found)==1,"duplicate or unexpected memory"
                key=found[0]
                assert "对方喜欢"+self.choices[key] in text and "/folk "+key in text,key
                remaining.remove(key)
            else:
                raise AssertionError("memory list did not terminate")
            assert not remaining,sorted(remaining)
            print("PASS 40 per-person memories via a single returning player's list",flush=True)
            t.cmd(p,"forget")
            dialog=view.page("清除居民记忆")
            view.choose(dialog,"确认清除")
            p.wait("已清除居民对你的交往记录",10)
            t.cmd(p,"memory","还没有交往记录")
            t.cmd(p,"news")
            paper=str(view.page("灯河镇报"))
            assert all(word in paper for word in ("苏璃","米娅","互通书信"))
            assert not any(word in paper for word in (*self.choices.values(),"我喜欢","QdCity"))
        finally:
            yard.detach(self.lab,p)
            yard.send(self.lab,"save-all flush","Saved the game",40)


def main():
    lab,udp=t.prepare(yard.base.options(),t.LOCAL,300,True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p,view=t.enter(lab)
            try:
                view.pack(True)
                run=Census(lab,p,view)
                run.visit()
            finally:
                yard.detach(lab,p)
                yard.send(lab,"save-all flush","Saved the game",40)
        run.audit(False)
        with lab.run():
            run.return_visit()
        run.audit(True)
        t.clean(lab,("我喜欢","能讲讲你自己的故事吗"))
        print("PASS all registered residents and collective erasure",lab.home.name,flush=True)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
