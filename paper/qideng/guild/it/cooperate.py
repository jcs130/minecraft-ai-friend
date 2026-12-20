"""Six complete letters, a guest's real workbench and the following day's trade. Lab only."""
from apprentice import start, session, stand, overnight, press_paper, opening
from market import *


def talk(lab,p,v,who,line="我回来了",title="往来书"):
    name=stand(lab,p,v,who)
    return ask(v,name,line,title)


def purchase(lab,p,v):
    quote=town(lab)["offers"]["sale:r10"]
    press(v,talk(lab,p,v,"r10","想买点东西","街坊手帖"),"购买 面包")
    press(v,v.page("确认购买"),"确认购买")
    v.page("交易回执")
    assert town(lab)["reserves"].get("r10",0)==0
    print("PASS sold out at bakery",quote["coins"],flush=True)
    return quote["coins"]


def learned(lab):
    rows=[u for u in saved(lab) if u.get("chaptersRead",{}).get("r03",0)>=4]
    assert len(rows)==1,len(rows)
    return rows[0]


def confirm(lab,p,v,who,page,action,*,miss=False):
    # A missed meeting also opens a 往来书. Require an actual advance on the same
    # signed arc. Only an explicit server refusal permits a fresh confirmation.
    before=learned(lab)
    arc=before["active"]["r03"]
    index=arc["position"]
    step=arc["steps"][index]
    assert step["target"]==who and step["type"] in {"talk","give","supply"}
    last=index+1==len(arc["steps"])
    if miss:
        assert step["type"]=="talk"
        travel(lab,p.name,(82,170,100))
    press(v,page,action)
    result=v.page("")
    if miss:assert "这一步替你留着" in str(result["body"]),result["body"]
    if "这一步替你留着" in str(result["body"]):
        assert "回到身边再看" in str(result["actions"])
        assert action not in str(result["actions"])
        if step["type"]!="talk":assert "没有收取物品" in str(result["body"])
        current=learned(lab)
        for key in ("active","circuits","pocket","fame","letters"):
            assert current[key]==before[key],(who,key)
        stand(lab,p,v,who)
        time.sleep(.55)
        press(v,result,"回到身边再看")
        fresh=v.page(action)
        assert "这一步替你留着" not in str(fresh["body"])
        assert fresh["actions"]!=page["actions"]
        press(v,page,action)
        time.sleep(.45)
        assert v.pages.empty() and learned(lab)["active"]["r03"]==arc
        page=fresh
        press(v,page,action)
        result=v.page("")
        print("PASS fresh joint confirmation, stale click ignored",who,"forced" if miss else "natural",flush=True)
    expected="灯下归档" if last else "往来书"
    assert expected in str(result["title"]) and "这一步替你留着" not in str(result["body"]),(who,index,result["body"])
    next_arc=learned(lab)["active"].get("r03")
    if last:assert next_arc is None
    else:
        assert next_arc["position"]==index+1 and next_arc["id"]==arc["id"],(who,index,result["body"])
    return page


def outsider(lab,p,price):
    from bulletin import go
    here(lab,p,112)
    q,w=t.enter(lab,"QdOther",2)
    artificial(lab,q.name)
    travel(lab,q.name,(112,78,18))
    go(lab,q,"r10")
    yard.send(lab,"give QdOther minecraft:wheat 12","Gave")
    press(w,ask(w,"阿禾"),"交付 小麦")
    press(w,w.page("确认交付"),"确认交付")
    result=w.page("交易回执")
    def other():
        return next(u for u in saved(lab) if not u["chaptersRead"])
    assert town(lab)["reserves"]["r10"]==4
    start=other()["pocket"]["EMERALD"]
    assert price<=start and not other()["circuits"] and not other()["letters"]
    go(lab,q,"r10")
    press(w,result,"再看一眼")
    press(w,w.page("街坊手帖"),"购买 面包")
    press(w,w.page("确认购买"),"确认购买")
    w.page("交易回执")
    after=other()
    assert after["pocket"]["BREAD"]==4 and after["pocket"].get("EMERALD",0)==start-price
    assert not after["circuits"] and not after["letters"] and town(lab)["reserves"].get("r10",0)==0
    here(lab,p,0)
    go(lab,q,"r03")
    page=ask(w,"雨笺","翻开合办簿","合办簿")
    assert "0 / 39" in str(page) and "阿禾" not in str(page)
    depart(lab,q,1)
    print("PASS second customer also paid",price,"for four new loaves, no private marks",flush=True)


def fifth(lab,p,v):
    u=learned(lab)
    assert u["apprentice"]=={"r03":7} and not u["active"]
    options=talk(lab,p,v,"r03","我们能两家合办吗","选一条路")
    assert "不响的面包铃" in str(options) and "阿禾" in str(options),str(options["body"])[:800]
    assert "柜上已不够一批" in str(options)
    press(v,options,"做面包")
    v.page("往来书")
    a=learned(lab)["active"]["r03"]
    assert a["joint"]["guest"]=="r10" and a["joint"]["ordinal"]==1
    assert not learned(lab)["circuits"] and not town(lab)["pendingPartners"]
    print("PASS selected sold-out baker",[(s["type"],s["target"]) for s in a["steps"]],flush=True)
    for pos,s in enumerate(a["steps"]):
        u=learned(lab)
        assert u["active"]["r03"]["position"]==pos and not u["circuits"] and not town(lab)["pendingPartners"]
        kind,who=s["type"],s["target"]
        if kind=="craft":
            assert who=="BREAD" and s["amount"]==1
            # The four already purchased loaves in the pocket are not fresh craft evidence.
            assert u["pocket"]["BREAD"]==4
            press_paper(lab,p,v,"wheat","bread",1)
            inspect(lab,lambda rows:any("r03" in u.get("active",{}) and u["active"]["r03"]["position"]==pos+1 for u in rows))
            offer=talk(lab,p,v,"r10","今天有什么委托","街坊手帖")
            give(lab,"wheat",12)
            press(v,offer,"交付 小麦")
            press(v,v.page("确认交付"),"确认交付")
            v.page("交易回执")
            assert town(lab)["reserves"]["r10"]==4 and learned(lab)["active"]["r03"]["position"]==pos+1
            continue
        assert kind in {"give","talk","supply"},kind
        name=stand(lab,p,v,who)
        if kind!="talk":give(lab,s["name"].lower(),s["amount"])
        page=ask(v,name,"我回来了","往来书")
        action="听"+name+"说" if kind=="talk" else "确认交给" if kind=="give" else "捐给"+name
        if pos==len(a["steps"])-1:
            before=learned(lab)
            receipt_button=confirm(lab,p,v,who,page,action)
            press(v,receipt_button,action)
            time.sleep(.5)
            after=learned(lab)
            assert v.pages.empty() and not after["active"]
            assert after["pocket"]["EMERALD"]==before["pocket"]["EMERALD"]+3
            assert after["fame"]==before["fame"]+12 and after["apprentice"]=={"r03":7}
            assert after["circuits"]=={"r03":{"round":1,"stamps":["r10"]}}
            assert after["chaptersRead"]=={"r03":5} and town(lab)["pendingPartners"]==["r10"]
            assert "不响的面包铃" in after["letters"]["r03"][0]["closing"]
            break
        confirm(lab,p,v,who,page,action)
    page=talk(lab,p,v,"r03","翻翻我们的合办簿","合办簿")
    assert "阿禾" in str(page) and "1 / 39" in str(page)
    print("PASS one collaboration, one public priority and one reward, no transferred marks",flush=True)


def next_day(lab,p,v,price):
    c=town(lab)
    order=c["offers"]["sale:r10"]
    assert c["partners"]==["r10"] and not c["pendingPartners"]
    assert order["coins"]==price-1 and "同业价" in order["reason"],order
    coins=learned(lab)["pocket"]["EMERALD"]
    assert purchase(lab,p,v)==price-1
    assert learned(lab)["pocket"]["EMERALD"]==coins-price+1
    options=talk(lab,p,v,"r03","一起开工吗","选一条路")
    assert "不响的面包铃" not in str(options["title"]) and "第2家" in str(options)
    press(v,options,"同行 ·")
    v.page("往来书")
    a=learned(lab)["active"]["r03"]
    assert a["joint"]["guest"] not in {"r03","r10"} and a["branch"]==2
    assert a["joint"]["ordinal"]==2 and a["practice"]==4
    assert any(s["type"]=="clear" and s["target"]!="illager_camp" for s in a["steps"])
    outsider(lab,p,price-1)
    print("PASS lower actual price next day",order["coins"],"new guest",a["joint"]["guest"],flush=True)
    return a


def sixth(lab,p,v,a):
    # The original pupil still has the lab effects from the first chapter after relog.
    effects=yard.send(lab,"data get entity QdCity active_effects","has the following")
    assert all(kind in effects for kind in ("resistance","fire_resistance","saturation")),effects
    for pos,s in enumerate(a["steps"]):
        u=learned(lab)
        assert u["active"]["r03"]["position"]==pos
        assert u["circuits"]["r03"]["stamps"]==["r10"]
        who=s["target"]
        kind=s["type"]
        if kind in ("gate","clear"):
            site=next(b for b in SITES if b["id"]==who)
            if kind=="gate":travel(lab,p.name,site["gate"])
            else:run(lab,p,v,site,0)
        else:
            assert kind=="talk"
            name=stand(lab,p,v,who)
            page=ask(v,name,"我回来了","往来书")
            confirm(lab,p,v,who,page,"听"+name+"说",miss=pos>0 and a["steps"][pos-1]["type"]=="clear")
        if pos+1<len(a["steps"]):
            inspect(lab,lambda rows:any("r03" in u.get("active",{}) and u["active"]["r03"]["position"]==pos+1 for u in rows))
    u=learned(lab)
    guest=a["joint"]["guest"]
    assert u["circuits"]["r03"]["stamps"]==["r10",guest]
    assert not u["active"] and town(lab)["pendingPartners"]==[guest]
    assert u["apprentice"]=={"r03":7} and u["recentSites"]["r03"]==site["id"]
    assert [leaf["number"] for leaf in u["letters"]["r03"]]==list(range(6,0,-1))
    print("PASS expedition, two distinct stamps, six letters and second collaboration priority",site["id"],flush=True)


def main():
    args=yard.base.options()
    lab,udp=opening(args)
    try:
        for which in (1,2,4,5,6,7):
            if which!=1:overnight(lab,args)
            with lab.run():
                loaded(lab)
                p,v=t.enter(lab,again=which!=1)
                if which==1:start(lab,p,v)
                if which<=4:session(lab,p,v,which)
                if which==4:price=purchase(lab,p,v)
                if which==5:fifth(lab,p,v)
                if which==6:fixed=next_day(lab,p,v,price)
                if which==7:
                    assert learned(lab)["active"]["r03"]==fixed and not town(lab)["partners"]
                    assert learned(lab)["circuits"]["r03"]["stamps"]==["r10"]
                    print("PASS expired public rate, preserved sixth letter",flush=True)
                    sixth(lab,p,v,fixed)
                depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)


if __name__=="__main__":main()
