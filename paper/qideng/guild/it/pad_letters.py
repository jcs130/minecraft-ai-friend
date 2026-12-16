"""Read an isolated remember.py pupil's two letters in a fresh client with virtual Controlify."""
import argparse
import hashlib
import json
import re
import sqlite3
import time
import uuid
from pathlib import Path

from build_city import prepare, loaded, t, yard
from market import visit, saved, town
import pad


def fixture(args):
    name=args.completed
    old=args.cache/name
    if not re.fullmatch(r"qd-[a-z_0-9-]{8}",name) or old.is_symlink() or old.resolve().parent!=args.cache:
        raise ValueError("only a remember.py fixture")
    key=str(uuid.UUID(bytes=hashlib.md5(b"OfflinePlayer:QdCity").digest(),version=3))
    src=(old/"plugins/QidengGuild/guild.sqlite").resolve(strict=True)
    if not src.is_relative_to(old.resolve()):raise ValueError("invalid lab")
    with sqlite3.connect(src.as_uri()+"?mode=ro",uri=True) as db:
        def read(who):
            return json.loads(db.execute("select data from guild_v1 where actor=?",(who,)).fetchone()[0])
        page=read(key)
        issue=read("town")["issues"][-1]
    db.close()
    assert page["chaptersRead"]=={"r03":2} and page["originChoices"]=={"r03":1}
    assert [x["number"] for x in page["letters"]["r03"]]==[2,1]
    assert issue["number"]==1 and issue["project"]=="lantern"
    assert issue["needed"]==12 and issue["delivered"]==(12 if issue["done"] else 7)
    pupil={field:page[field] for field in (
        "chaptersRead","originChoices","latestChoices","memories","apprentice","esteem","lastRoute","letters","lastPractice")}
    # Only the two archived chapters and public outcome are replayed. Do not copy the active
    # third letter, the new city's inventory, any credentials or any account beyond this fixture.
    lab,udp=prepare(args)
    target=lab.home/"plugins/QidengGuild/guild.sqlite"
    if not lab.home.name.startswith("qd-") or lab.home.resolve().parent!=args.cache or target.exists():
        raise ValueError("new lab only")
    target.touch(exist_ok=False)
    # The real dawn transition picks the new project, distinct from the one just closed.
    today=(int(time.time())+3*3600)//86400
    last={"season":1,"situation":"lantern","day":today-1,"opening":today-4,
          "progress":issue["delivered"],"need":issue["needed"]}
    with sqlite3.connect(target) as db:
        db.execute("create table guild_v1(actor text primary key,data text not null)")
        db.executemany("insert into guild_v1 values(?,?)",[(key,json.dumps(pupil)),
            ("town",json.dumps(last))])
    db.close()
    return lab,udp


def scene_test(lab,tmp,scene,log):
    def press(keys):
        for key in keys.split():scene("joy-"+key,.62)
    def photo(name,title="",focus=""):
        scene("shot-"+name,1.3)
        out=log()
        assert "QDLAB recorded shot-"+name in out
        if title:assert "QDLAB screen shot-"+name+" "+title in out,(name,title)
        else:assert "QDLAB world shot-"+name in out,name
        if focus:assert "QDLAB selected shot-"+name+" "+focus in out,(name,focus)
    city=town(lab)
    assert city["situation"]!="lantern" and city["issues"][0]["project"]=="lantern"
    scene("joy-connect",2)
    assert "Qideng Lab Gamepad" in log()
    lab.send("time set 1000")
    lab.send("weather clear")
    t._move(lab,"0.5 71 18.5 0 0")
    t._settled(lab,0,False)
    time.sleep(7)
    visit(lab,"r03")
    scene("guild-journal",2)
    press("down down left")
    photo("fold","旧信夹","第1回")
    press("a down down left")
    photo("firstpage","旧信夹","第2回")
    press("a down down left right")
    photo("nextpage","旧信夹","读下一封")
    press("a")
    photo("secondlook","选一条路")
    press("b")
    photo("closedbook")
    assert not saved(lab)[0].get("active")
    visit(lab,"r03")
    scene("guild-continue",2)
    press("down down left")
    photo("thirdpage","选一条路")
    press("a")
    photo("signed","往来书")
    u=saved(lab)[0]
    assert u["active"]["r03"]["branch"]==1 and u["active"]["r03"]["thread"]=="少一拍的船谣"
    assert u["chaptersRead"]=={"r03":2} and len(u["letters"]["r03"])==2
    press("b")
    photo("lettersback")
    print("PASS private notebook, first page and back, unsigned preview, direct title and signed third letter",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path)
    parser.add_argument("--completed",required=True,help="stopped remember.py lab, without --legacy")
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    pad.run(args,args.client_home,scene_test,setup=fixture,on_ready=loaded)
