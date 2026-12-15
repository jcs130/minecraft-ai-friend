"""Check automatic island correspondence with and without a nearby visitor."""
from pathlib import Path
import sqlite3
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as t
import sky_check as sky
from village import yard

INTERVAL=15


def main():
    lab,udp=t.prepare(yard.base.options(),t.LOCAL,INTERVAL,True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p,view=t.enter(lab)
            try:
                with sky._observe(lab,p) as (wire,_):
                    wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
                    time.sleep(INTERVAL+1)
                    before=t.stats(lab)
                    assert before["island"]==6
                    assert before["spontaneous"]==before["letterPending"]==before["islandLetters"]==0
                    print("PASS no mail on the unvisited island",flush=True)
                    wire.arrive(lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
                    p.wait("〔云笺〕林汐写给薇拉",36)
                    p.wait("〔回笺〕薇拉",5)
                    first=t.stats(lab)
                    assert first["islandLetters"]==first["spontaneous"]==1 and first["islandTurns"]==0
                    assert first["mailLocal"]==(2 if t.LOCAL else 0),first
                    print("PASS spontaneous two-sided letter, local decisions",first["mailLocal"],flush=True)
                    wire.arrive(lab,"sky back",sky.HOME,sky.DEPARTURE)
                    time.sleep(2*INTERVAL+1)
                    after=t.stats(lab)
                    assert after["islandLetters"]==after["spontaneous"]==1
                    assert after["letterPending"]==after["letterDropped"]==after["islandTurns"]==0
                    t.cmd(p,"news")
                    text=str(view.page("灯河镇报"))
                    assert all(a in text for a in ("林汐","薇拉","互通书信")) and "QdCity" not in text
                    print("PASS no recurring exchange after departure, public news only",flush=True)
            finally:
                yard.detach(lab,p)
                yard.send(lab,"save-all flush","Saved the game",40)
        db=lab.home / "plugins/QidengSociety/diary.sqlite"
        with sqlite3.connect(db.resolve().as_uri()+"?mode=ro",uri=True) as conn:
            assert conn.execute("pragma quick_check").fetchone()==("ok",)
            rows=conn.execute("select actor,peer,interest,visits from bonds where actor in ('linxi','vera')").fetchall()
            assert set(rows)=={("linxi","a:vera","",1),("vera","a:linxi","",1)},rows
        t.clean(lab)
        print("PASS both agents remember only each other",lab.home.name,flush=True)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
