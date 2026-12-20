"""No time acceleration. Observe the ordinary invitation scheduler from two consenting fixture accounts."""
import time
from contextlib import closing
import sqlite3

import village as t
from village import yard
from natural import watch
from correspondence import depart,press
from letters import add,letter,state


def main():
    lab,udp=t.prepare(yard.base.options())
    print("INVITATIONS LAB",lab.home.name,flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p,v=t.enter(lab)
            q,w=t.enter(lab,"QdOther",2)
            keys=("地图上空着的角","风里的薄荷","同行完成")
            a,b=watch(p,keys),watch(q,keys)
            t._move(lab,"0.5 71 24.5 0 0")
            add(v,"r05","归帆")
            muted=add(w,"r01","木槿")
            press(w,muted,"好友管理")
            press(w,w.page("好友名片"),"静音这位好友")
            w.page("写给 木槿")
            state(lab,q,"r01",("NONE",0,1))
            before=t.stats(lab)
            state(lab,p,"r05",("INVITED",0,0),67)
            time.sleep(7)
            assert a==dict.fromkeys(keys,0)|{keys[0]:1} and not any(b.values())
            assert v.pages.empty() and w.pages.empty(), "a background letter opened a modal"
            state(lab,q,"r01",("NONE",0,1))
            after=t.stats(lab)
            assert before["local"]==after["local"]==0
            assert before["fallback"]==after["fallback"], "scheduler submitted a player turn"
            print("PASS one addressed letter after the real delay, no modal, no nearby, muted or model delivery",flush=True)
            press(v,letter(v,"r05","写给 归帆"),"查看邀约")
            offer=v.page("地图上空着的角")
            press(v,offer,"婉拒邀约")
            v.page("写给 归帆")
            state(lab,p,"r05",("NONE",0,0))
            press(v,offer,"接受同行")
            time.sleep(2)
            state(lab,p,"r05",("NONE",0,0))
            db=lab.home/"plugins/QidengCommons/penbook.sqlite"
            with closing(sqlite3.connect(db.resolve().as_uri()+"?mode=ro",uri=True)) as con:
                due,last=con.execute("select next,last from links where actor='r05'").fetchone()
                assert due-last==86_400_000
            print("PASS refusal survives replay, 24-hour cooldown stored",flush=True)
            depart(lab,q,1)
            yard.detach(lab,p)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
