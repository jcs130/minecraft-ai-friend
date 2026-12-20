"""Carry an ordinary letter into two shop lessons and a signed expedition; simulate closed lab dates."""
from letters_route import episode,step,opening
from worksite import click
from village import _varint
from homecoming import PEOPLE,STAFF
from bulletin import staff
from market import *


def stand(lab,p,v,who):
    if who in STAFF:
        staff(lab,p,v,who)
        return STAFF[who][0]
    name,_,place=PEOPLE[who]
    if place=="百工渡":
        yard.command(p,"go","驿站抵达 · 百工渡")
        yard.until(lab,yard.active,25,"on duty")
        yard.send(lab,f"execute at @e[tag=qd_pier_{who},limit=1] run tp QdCity ~ ~ ~","Teleported QdCity")
    else:
        here(lab,p,{"云津里":0,"杉岚宿":-112,"白石镇":112}[place])
        if who.startswith("s"):
            tag=f"qd_worker_{who[1]}_{who[2]}"
            yard.send(lab,f"execute at @e[tag={tag},limit=1] run tp QdCity ~ ~ ~","Teleported QdCity")
        else:visit(lab,who)
    return name


def press_paper(lab,p,v,raw_item="sugar_cane",product="paper",count=3):
    # Genuine 3x3 table with an empty input grid and three separate ingredient stacks.
    travel(lab,p.name,(82,170,100))
    for slot in (0,1,2):
        yard.send(lab,f"item replace entity QdCity hotbar.{slot} with {raw_item}","Replaced|Set|replaced")
    v.window.menu=None
    click(v,82,170,102)
    time.sleep(.59)
    box=v.window.menu
    assert box is not None and box>0
    for raw in (37,1,38,2,39,3,0):
        p._guard()
        ident=_varint(box)+_varint(v.window.state)
        p._send(0x12,ident+struct.pack(">hBBBB",raw,0,1 if raw==0 else 0,0,0))
        time.sleep(.35)
    p._send(0x13,_varint(box))
    time.sleep(.55)
    assert amount(lab,product)>=count
    print("PASS native table result",product,count,flush=True)


def mark(lab):
    return saved(lab)[0]["apprentice"].get("r03",0)


def start(lab,p,v):
    episode(lab,p,v)
    step(lab,v,"s03","听江舟说")
    give(lab,"ink_sac",2)
    step(lab,v,"r03","确认交给","灯下归档")
    assert mark(lab)==0 and saved(lab)[0]["chaptersRead"]["r03"]==1
    travel(lab,p.name,(82,170,100))
    yard.send(lab,"fill 81 169 99 84 169 105 stone","Successfully filled|filled")
    yard.send(lab,"setblock 82 170 102 crafting_table","Changed|Set|Successfully")
    yard.send(lab,"setblock 82 171 103 bookshelf","Changed|Set|Successfully")
    print("PASS personal opening retained",flush=True)


def session(lab,p,v,which):
    stand(lab,p,v,"r03")
    options=ask(v,"雨笺","我能跟你学手艺吗","选一条路")
    assert "抄本留白" in str(options)
    press(v,options,{1:"做纸",2:"验看书架",4:"探路"}[which])
    v.page("往来书")
    a=saved(lab)[0]["active"]["r03"]
    assert a["practice"]==which, a
    print("CLASS",which,[(s["type"],s["target"]) for s in a["steps"]],flush=True)
    old=mark(lab)
    for pos,task in enumerate(a["steps"]):
        u=saved(lab)[0]
        assert u["active"]["r03"]["position"]==pos and mark(lab)==old
        kind=task["type"]
        who=task["target"]
        if kind in ("give","talk","supply"):
            name=stand(lab,p,v,who)
            if kind=="give":give(lab,task["name"].lower(),task["amount"])
            if kind=="supply":
                assert who=="r03"
                give(lab,"paper",9)
            page=ask(v,name,"我回来了","往来书")
            if which==1 and (kind=="give" or (who=="s01" and pos>0)):
                # Walk out with the letter open, then return without retyping a greeting.
                label="确认交给" if kind=="give" else "听"+name+"说"
                prior=saved(lab)[0]
                count=amount(lab,task["name"].lower()) if kind=="give" else None
                travel(lab,p.name,(82,170,100))
                press(v,page,label)
                paused=v.page("回到身边再看")
                assert "这一步替你留着" in str(paused) and "带我认路" in str(paused)
                assert label not in str(paused["actions"])
                assert saved(lab)[0]["active"]["r03"]==prior["active"]["r03"]
                if count is not None:
                    assert amount(lab,task["name"].lower())==count
                    assert "没有收取物品" in str(paused)
                stand(lab,p,v,who)
                time.sleep(.55)
                press(v,paused,"回到身边再看")
                resumed=v.page(label)
                press(v,page,label)
                time.sleep(.45)
                assert v.pages.empty() and saved(lab)[0]["active"]["r03"]==prior["active"]["r03"]
                page=resumed
                print("PASS missed, returned and checked again",who,kind,flush=True)
            if kind=="supply":
                press(v,page,"出售纸")
                press(v,v.page("确认交付"),"确认交付")
                v.page("交易回执")
                assert town(lab)["exchanged"]["take:r03"]==1
            else:
                action="确认交给" if kind=="give" else "听"+name+"说"
                press(v,page,action)
                response=v.page("灯下归档" if pos+1==len(a["steps"]) else "往来书")
                # This is a walking resident. Distinguish an actual server refusal from the
                # ordinary next page; both have the title 往来书. Never replay a stale click.
                if "这一步替你留着" in str(response):
                    assert "回到身边再看" in str(response["actions"])
                    assert saved(lab)[0]["active"]["r03"]["position"]==pos
                    if kind=="give":assert "没有收取物品" in str(response)
                    stand(lab,p,v,who)
                    press(v,response,"回到身边再看")
                    press(v,v.page(action),action)
                    retry=v.page("灯下归档" if pos+1==len(a["steps"]) else "往来书")
                    assert "这一步替你留着" not in str(retry),retry["body"]
                    print("PASS new confirmation after resident moved",who,kind,flush=True)
        elif kind=="craft":
            assert who=="PAPER"
            press_paper(lab,p,v)
        elif kind=="inspect":
            assert who=="BOOKSHELF"
            yard.send(lab,"tp QdCity 82.5 170 100.5 0 6","Teleported")
            time.sleep(.75)
            press(v,menu(v,"街坊来信","quests"),"雨笺 · 灯下抄本 · 第")
            press(v,v.page("往来书"),"核验眼前的书架")
            v.page("往来书")
        elif kind in ("gate","clear"):
            site=next(s for s in SITES if s["id"]==who)
            if kind=="gate":travel(lab,p.name,site["gate"])
            else:run(lab,p,v,site,0)
        else:raise AssertionError(task)
        if pos+1<len(a["steps"]):
            inspect(lab,lambda rows:rows[0]["active"]["r03"]["position"]==pos+1)
    assert mark(lab)==old|which
    u=saved(lab)[0]
    print("PASS class",a["title"],a["choice"],mark(lab),flush=True)
    if which==4:
        assert u["apprentice"]["r03"]==7 and u["recentSites"]["r03"]==site["id"]
    else:
        assert not u["recentSites"]
    stand(lab,p,v,"r03")
    page=ask(v,"雨笺","我还有什么委托")
    assert ("熟客" in str(page))==(which==4)


def overnight(lab,args):
    # Only the date of this synthetic pupil is aged. No inventory, receipts or course bits are issued.
    root=lab.home.resolve(strict=True)
    if root.parent!=args.cache.resolve() or not root.name.startswith("qd-") or lab.proc.poll() is None:
        raise ValueError("expected closed synthetic lab")
    dbfile=(root/"plugins/QidengGuild/guild.sqlite").resolve(strict=True)
    if not dbfile.is_relative_to(root):raise ValueError("invalid fixture")
    with sqlite3.connect(dbfile) as db:
        for actor,text in db.execute("select actor,data from guild_v1").fetchall():
            row=json.loads(text)
            row["day"]-=1
            if actor=="town":row["opening"]-=1
            db.execute("update guild_v1 set data=? where actor=?",(json.dumps(row),actor))
    db.close()


def main():
    args=yard.base.options()
    lab,udp=opening(args)
    try:
        for which in (1,2,4):
            if which!=1:overnight(lab,args)
            with lab.run():
                loaded(lab)
                p,v=t.enter(lab,again=which!=1)
                if which==1:start(lab,p,v)
                session(lab,p,v,which)
                depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)


if __name__=="__main__":main()
