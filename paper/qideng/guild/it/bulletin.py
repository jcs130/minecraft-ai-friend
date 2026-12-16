"""Continuation by a second, unrelated ordinary player after an actual newsstand refresh."""
from market import *


def staff(lab,p,v,person="alia"):
    from homecoming import STAFF
    if person in STAFF:
        name,pos=STAFF[person]
        travel(lab,p.name,pos)
        # The teleport may arrive well before the 20-tick clerk service and client tracker.
        for _ in range(40):
            try:
                uid=t._single(lab,"qd_desk_"+person)
                if uid in v.window.entities:break
            except AssertionError:pass
            time.sleep(.25)
        else:raise AssertionError(("missing tracked clerk",person))


def go(lab,p,who):
    tag="qd_resident_"+who
    if re.fullmatch("s[0-2][0-4]",who):tag="qd_worker_"+who[1]+"_"+who[2]
    selector="@e[tag="+tag+",limit=1]"
    yard.send(lab,f"execute at {selector} run tp {p.name} ~ ~ ~2 facing entity {selector} eyes","Teleported "+p.name)
    time.sleep(.8)


def user(lab,first=False):
    rows=[u for u in saved(lab) if bool(u.get("relays",0))==first]
    assert len(rows)==1,len(rows)
    return rows[0]


def bulletin(lab,donate=False):
    p,v=t.enter(lab,"QdOther")
    artificial(lab,p.name)
    staff(lab,p,v)
    board=ask(v,"阿莉娅","昨天的货怎么样了","今日号外")
    assert "修灯人的午钟" in str(board) and "窗下多了一道线" in str(board)
    press(v,board,"修灯人的午钟")
    distant=v.page("续闻来信")
    assert "带我去找竹声" in str(distant) and "QdCity" not in str(board)+str(distant)
    here(lab,p,112)
    go(lab,p,"r09")
    offer=ask(v,"竹声","昨天那事有下文吗","续闻来信")
    assert "留给夜班的那炉" in str(offer) and "补料" in str(offer)
    press(v,offer,"留店")
    v.page("往来书")
    press(v,offer,"走访")
    time.sleep(.35)
    u=user(lab)
    a=u["active"]["r09"]
    assert a["dispatch"]["branch"]==1 and a["dispatch"]["source"]=="r10" and not u["chaptersRead"]
    assert not u["slips"] and not u["relays"] and v.pages.empty()
    go(lab,p,"r10")
    press(v,ask(v,"阿禾","街巷新事","往来书"),"听阿禾说")
    page=v.page("往来书")
    yard.send(lab,f"tp {p.name} 82.5 170 100.5 0 6","Teleported")
    time.sleep(.95)
    press(v,page,"核验眼前的灯笼")
    v.page("往来书")
    assert user(lab)["active"]["r09"]["position"]==2
    go(lab,p,"r09")
    q=ask(v,"竹声","昨天的货","往来书")
    assert "出售铁粒" in str(q) and "捐助" in str(q)
    qty=6 if donate else 16
    yard.send(lab,f"give {p.name} iron_nugget {qty}","Gave")
    time.sleep(.45)
    q=ask(v,"竹声","昨天的货","往来书")
    if donate:
        press(v,q,"捐给竹声")
        v.page("往来书")
        assert not town(lab)["exchanged"].get("take:r09") and town(lab)["stocks"]["IRON_NUGGET"]==6
    else:
        press(v,q,"出售铁粒")
        confirm=v.page("确认交付")
        press(v,confirm,"确认交付")
        receipt=v.page("交易回执")
        press(v,confirm,"确认交付")
        time.sleep(.49)
        assert v.pages.empty() and town(lab)["exchanged"]["take:r09"]==1 and "接着看信" in str(receipt)
    assert user(lab)["active"]["r09"]["position"]==3
    yard.send(lab,f"clear {p.name} iron_nugget 0","No items")
    staff(lab,p,v)
    press(v,ask(v,"阿莉娅","街巷新事","往来书"),"听阿莉娅说")
    v.page("往来书")
    here(lab,p,112)
    go(lab,p,"r09")
    before=user(lab)
    end=ask(v,"竹声","昨天那事","往来书")
    press(v,end,"听竹声说")
    page=v.page("续闻  /  回信")
    assert "第二个停口" in str(page)
    press(v,end,"听竹声说")
    time.sleep(.5)
    u=user(lab)
    assert v.pages.empty() and not u["active"] and not u["chaptersRead"] and u["dispatchCount"]==1
    assert u["fame"]==before["fame"]+8 and u["pocket"]["EMERALD"]==before["pocket"].get("EMERALD",0)+2
    assert town(lab)["filed"]==["r10"] and town(lab)["handoffs"]==["r09"] and not town(lab)["newLeads"]
    assert "留店" not in str(ask(v,"竹声","昨天那事","续闻来信")["actions"])
    print("PASS news by QdCity, fresh QdOther investigated, no personal history, one actual",
        "donation" if donate else "sale", "and one priority shop",flush=True)
    depart(lab,p,0)
    p,v=t.enter(lab,again=True)
    here(lab,p,112)
    go(lab,p,"r09")
    choice=ask(v,"竹声","昨天那事","续闻来信")
    assert "已有回音" in str(choice)
    press(v,choice,"走访")
    v.page("往来书")
    go(lab,p,"r10")
    press(v,ask(v,"阿禾","街巷新事","往来书"),"听阿禾说")
    page=v.page("往来书")
    yard.send(lab,f"tp {p.name} 82.5 170 100.5 0 6","Teleported")
    time.sleep(.82)
    press(v,page,"核验眼前的灯笼")
    v.page("往来书")
    activity=user(lab,True)["active"]["r09"]
    s=next(k for k in SITES if k["id"]==activity["dispatch"]["site"])
    assert s["id"]==town(lab)["pressure"] and activity["position"]==2
    assert activity["steps"][2]["type"]=="gate" and activity["steps"][2]["target"]==s["id"]
    travel(lab,p.name,s["gate"])
    inspect(lab,lambda rows:any(u.get("active",{}).get("r09",{}).get("position")==3 for u in rows))
    witness=activity["steps"][3]["target"]
    people=(ROOT/"society/src/main/resources/people.yml").read_text("utf8")
    name,_,place=re.search(r'^  - "'+witness+r"\|([^|]+)\|([^|]+)\|([^|]+)\|",people,re.M).groups()
    if place=="百工渡":
        yard.command(p,"go","驿站抵达 · 百工渡")
        yard.until(lab,yard.active,25,"on duty")
        yard.send(lab,f"execute at @e[tag=qd_pier_{witness},limit=1] run tp {p.name} ~ ~ ~","Teleported "+p.name)
    else:
        style=("云津里","杉岚宿","白石镇").index(place)
        here(lab,p,next(x for n,x,_,_ in t.TOWNS if n==style))
        go(lab,p,witness)
    press(v,ask(v,name,"昨天的货","往来书"),"听"+name+"说")
    v.page("往来书")
    staff(lab,p,v)
    press(v,ask(v,"阿莉娅","续闻","往来书"),"听阿莉娅说")
    v.page("往来书")
    here(lab,p,112)
    go(lab,p,"r09")
    before=user(lab,True)
    press(v,ask(v,"竹声","街巷新事","往来书"),"听竹声说")
    assert "第二束光" in str(v.page("续闻  /  回信"))
    u=user(lab,True)
    assert not u["active"] and u["dispatchCount"]==1 and not u["chaptersRead"]
    assert u["fame"]==before["fame"]+10 and u["pocket"]["EMERALD"]==before["pocket"].get("EMERALD",0)+3
    assert town(lab)["handoffs"]==["r09"] and town(lab)["filed"]==["r10"] and not town(lab)["newLeads"]
    print("PASS other branch after first settlement, entrance",s["id"],"witness",name,"private ending, no priority overwrite",flush=True)
    depart(lab,p,0)
