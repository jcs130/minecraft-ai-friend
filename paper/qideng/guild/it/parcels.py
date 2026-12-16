"""Real bread handover, a sightline, return visit and personal workbench in disposable Paper labs."""
from dispatch import *
from torch import grid


def state(lab,origin,index):
    u=saved(lab)[0]
    a=u["active"][origin]
    assert a["position"]==index and a["relay"]["receipt"]["issuer"]==origin
    return u,a


def choose(v,receipt,title,label):
    press(v,receipt,"顺路 · "+title)
    options=v.page("顺路托付")
    press(v,options,label)
    result=v.page("往来书")
    press(v,options,label)
    time.sleep(.55)
    assert v.pages.empty()
    return result


def work(lab,p,v):
    artificial(lab)
    lab.send("time set 1000")
    lab.send("weather clear")
    here(lab,p,112)
    visit(lab,"r10")
    give(lab,"emerald",12)
    base=town(lab)
    price=base["offers"]["sale:r10"]["coins"]
    press(v,ask(v,"阿禾"),"购买 面包")
    press(v,v.page("确认购买"),"确认购买")
    receipt=v.page("交易回执")
    u=saved(lab)[0]
    assert not u["active"] and u["slips"]["r10"]["coins"]==price and u["pocket"]["BREAD"]==4
    choose(v,receipt,"留给夜班的那炉","验看灯笼")
    u,a=state(lab,"r10",0)
    assert u["pocket"]["BREAD"]==4 and a["relay"]["fare"]==price+1 and not u["chaptersRead"]
    assert a["relay"]["recipient"]=="r09" and not u["slips"]
    print("PASS sale, actual receipt, invitation opt in, old acceptance refused",flush=True)
    visit(lab,"r09")
    page=ask(v,"竹声","给你捎货来了","往来书")
    press(v,page,"确认交给竹声")
    nextpage=v.page("往来书")
    u,a=state(lab,"r10",1)
    assert not u["pocket"].get("BREAD") and town(lab)["stocks"]["BREAD"]==base["stocks"].get("BREAD",0)+4
    print("PASS bread x4 handed over once, zero remaining",flush=True)
    # Keep the target out of the player's sight behind a wall for the first confirmation.
    yard.send(lab,"fill 81 169 99 84 169 105 minecraft:stone","Successfully filled|filled")
    yard.send(lab,"setblock 82 170 103 stone","Changed|Set|Successfully")
    yard.send(lab,"setblock 82 171 103 lantern","Changed|Set|Successfully")
    yard.send(lab,"setblock 82 171 102 stone","Changed|Set|Successfully")
    yard.send(lab,"tp QdCity 82.5 170 100.5 0 6","Teleported")
    time.sleep(1)
    press(v,nextpage,"核验眼前的灯笼")
    p.wait("没看清灯笼")
    state(lab,"r10",1)
    yard.send(lab,"setblock 82 171 102 air","Changed|Set|Successfully")
    press(v,menu(v,"街坊来信","quests"),"留给夜班的那炉")
    press(v,v.page("往来书"),"核验眼前的灯笼")
    v.page("往来书")
    state(lab,"r10",2)
    print("PASS hidden lamp refused, visible lamp recorded, no need to break it",flush=True)


def claim(lab,p,v):
    here(lab,p,112)
    visit(lab,"r09")
    press(v,ask(v,"竹声","捎货的事","往来书"),"听竹声说")
    v.page("往来书")
    u,a=state(lab,"r10",3)
    visit(lab,"r10")
    page=ask(v,"阿禾","小票办好了","往来书")
    press(v,page,"听阿禾说")
    v.page("顺路  /  回条")
    press(v,page,"听阿禾说")
    time.sleep(.55)
    done=saved(lab)[0]
    assert not done["active"] and done["referral"]=="r09" and done["relays"]==1 and not done["chaptersRead"]
    assert done["fame"]-u["fame"]==a["relay"]["fame"]
    assert done["pocket"]["EMERALD"]==a["relay"]["fare"] and v.pages.empty()
    assert not done["originChoices"] and town(lab)["handoffs"]==["r09"]
    print("PASS original price plus 1, referral remembered, no chapter skip or duplicate claim",flush=True)
    visit(lab,"r09")
    give(lab,"iron_nugget",16)
    press(v,ask(v,"竹声"),"交付 铁粒")
    press(v,v.page("确认交付"),"确认交付")
    choose(v,v.page("交易回执"),"烘炉窗边的灯","做火把")
    assert amount(lab,"iron_nugget")==0
    u,a=state(lab,"r09",0)
    assert a["relay"]["referred"] and not a["relay"]["receipt"]["bought"]
    assert a["relay"]["fame"]>=6 and a["steps"][0]["type"]=="talk"
    visit(lab,"r10")
    press(v,ask(v,"阿禾","捎个回执","往来书"),"听阿禾说")
    v.page("往来书")
    state(lab,"r09",1)
    for i,kind in enumerate(("coal","stick")):
        yard.send(lab,f"item replace entity QdCity hotbar.{i} with "+kind,"Replaced|Set|replaced")
    time.sleep(.4)
    for slot in (36,1,37,3):grid(v,slot)
    grid(v,0,1)
    assert amount(lab,"torch")==4
    state(lab,"r09",2)
    visit(lab,"r10")
    press(v,ask(v,"阿禾","捎货的事","往来书"),"听阿禾说")
    v.page("往来书")
    before,_=state(lab,"r09",3)
    visit(lab,"r09")
    press(v,ask(v,"竹声","我把托付办好了","往来书"),"听竹声说")
    v.page("顺路  /  回条")
    after=saved(lab)[0]
    assert after["relays"]==2 and after["daily"]["relay"]==2 and after["referral"]=="r10"
    assert set(town(lab)["handoffs"])=={"r09","r10"}
    assert after["fame"]-before["fame"]==a["relay"]["fame"]
    assert after["pocket"]["EMERALD"]==before["pocket"]["EMERALD"]+2
    assert amount(lab,"iron_nugget")==0 and not after["active"] and not after["chaptersRead"]
    print("PASS linked lamp shop bought 16 nuggets, only receipt required, real 2x2 torch craft and bonus",flush=True)


def next_morning(lab,args,news,donate):
    # Prepare only this stopped, generated fixture. The clock and all production state stay untouched.
    root=lab.home.resolve(strict=True)
    if root.parent!=args.cache.resolve() or not root.name.startswith("qd-") or lab.proc.poll() is None:
        raise ValueError("expected closed synthetic lab")
    dbfile=(root/"plugins/QidengGuild/guild.sqlite").resolve(strict=True)
    if not dbfile.is_relative_to(root):raise ValueError("invalid fixture")
    before=town(lab)
    assert set(before["handoffs"])=={"r09","r10"}
    with sqlite3.connect(dbfile) as db:
        for actor,content in db.execute("select actor,data from guild_v1").fetchall():
            row=json.loads(content)
            row["day"]-=1
            if actor=="town":
                row["opening"]-=1
                row["stocks"]["WHEAT"]=24
                row["stocks"]["IRON_NUGGET"]=32
                # Make room for exactly two batches of each shop.
                for k in ("r09","r10"):row["reserves"].pop(k,None)
            db.execute("update guild_v1 set data=? where actor=?",(json.dumps(row),actor))
    db.close()
    with lab.run():
        loaded(lab)
        current=town(lab)
        assert current["day"]==before["day"] and set(current["routes"])=={"r09","r10"}
        assert not current["handoffs"]
        for actor,n,coins in (("r09",4,3),("r10",8,2)):
            assert current["made"][actor]==2 and current["reserves"][actor]==n
            offer=current["offers"]["sale:"+actor]
            assert offer["coins"]==coins and "昨天街坊" in offer["reason"]
        assert all(not current["stocks"].get(k,0) for k in ("WHEAT","IRON_NUGGET"))
        p,v=t.enter(lab,again=True)
        here(lab,p,112)
        visit(lab,"r10")
        page=ask(v,"阿禾")
        press(v,page,"购买 面包")
        price=v.page("确认购买")
        assert "昨天街坊" in str(price)
        press(v,price,"确认购买")
        receipt=v.page("交易回执")
        assert "顺路" in str(receipt)
        u=saved(lab)[0]
        assert u["relays"]==2 and not u["daily"].get("relay") and u["slips"]["r10"]["coins"]==2
        print("PASS synthetic dawn in real Paper, paid 2, two batches per recipient, depleted input, daily space and renewed ticket",flush=True)
        depart(lab,p,0)
        if news:
            from bulletin import bulletin
            bulletin(lab,donate)


def main():
    morning="--dawn" in sys.argv
    if morning:sys.argv.remove("--dawn")
    news="--news" in sys.argv
    donate="--donate" in sys.argv
    if news:sys.argv.remove("--news")
    if donate:sys.argv.remove("--donate")
    if donate and not news or news and not morning:raise ValueError("use --dawn --news [--donate]")
    args=yard.base.options()
    lab,udp=prepare(args)
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            work(lab,p,v)
            depart(lab,p,0)
            yard.send(lab,"save-all flush","Saved the game",65)
        expected=state(lab,"r10",2)
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab,again=True)
            assert expected==state(lab,"r10",2)
            print("PASS actual restart before referral",flush=True)
            claim(lab,p,v)
            depart(lab,p,0)
        if morning:next_morning(lab,args,news,donate)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
