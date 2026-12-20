"""Real 777 callbacks for the forty original stores. Synthetic accounts and disposable worlds only.

The fixture supplies materials and travel. No ledger edits, promotion, timer changes or quest bypass.
Use --area towns, dock, sky, or a district / shop key to repeat one stretch independently.
"""
from queue import Empty
import re
import struct
import sys
import time
from market import (ROOT, amount, give, here, loaded, prepare, press, saved, t, town, yard)
from correspondence import depart
from chapters import sky


ISLAND={
    "linxi":("林汐",11,(.5,97.,99.5)), "barton":("巴顿",12,(9.5,97.,16.5)),
    "suli":("苏璃",13,(-9.5,97.,29.5)), "mia":("米娅",14,(9.5,97.,29.5)),
    "allen":("艾伦",15,(28.5,97.,3.)), "vera":("薇拉",20,(-10.5,97.,15.5)),
}
TOWNS={"云津里":0,"杉岚宿":-112,"白石镇":112}
CAST={row[0]:(row[1],row[3]) for ln in (ROOT/"society/src/main/resources/people.yml").read_text("utf8").splitlines()
      if ln.startswith('  - "') for row in (ln[5:].split("|"),)}
CAST.update({k:(v[0],"浮空岛") for k,v in ISLAND.items()})
RES=ROOT/"guild/src/main/resources"


def rows(name):
    return [ln.split("|") for ln in (RES/name).read_text("utf8").splitlines() if ln and ln[0]!="#"]


SHOPS={k:v for k,*v in rows("trades.tsv")}
PARCEL={k:v for k,*v in rows("relays.tsv")}
PATRON={r[1]:r[4] for r in rows("patrons.tsv")}
assert SHOPS.keys()==PARCEL.keys()==PATRON.keys()==CAST.keys() and len(CAST)==40


def approach(lab,k):
    if k in ISLAND:return
    tag=("qd_worker_"+k[1]+"_"+k[2] if re.fullmatch("s[0-2][0-4]",k) else
         "qd_pier_"+k if CAST[k][1]=="百工渡" else "qd_resident_"+k)
    selector="@e[tag="+tag+",limit=1]"
    yard.send(lab,f"execute at {selector} run tp QdCity ~ ~ ~ facing entity {selector} eyes","Teleported QdCity")
    time.sleep(.48)


def labels(panel):
    return [b["label"]["text"] for b in panel["actions"]]


def one(lab,p,v,k,index):
    name,district=CAST[k]
    title,raw,input_count,item,size,_,_,friend,_=SHOPS[k]
    n=int(input_count)
    output=int(size)
    print("VISIT",index,k,name,district,flush=True)
    c=town(lab)
    take=c["offers"]["take:"+k]
    sale=c["offers"]["sale:"+k]
    assert (take["kind"],take["count"],sale["kind"],sale["count"])==(raw,n,item,output)
    assert c["reserves"][k]==output
    assert amount(lab,raw.lower())==0
    give(lab,raw.lower(),n)
    time.sleep(1.1)
    approach(lab,k)
    p.say(name+"，今天有什么委托")
    try:
        info=v.page("街坊手帖")
    except Empty:
        # Only the read-only question may be repeated after a moving shopkeeper walks off.
        # Never repeat a confirmation or ignore a different panel.
        if k in ISLAND:raise
        p.check()
        print("REVISIT",k,"no panel after 10s",flush=True)
        assert amount(lab,raw.lower())==n and town(lab)["exchanged"]==c["exchanged"]
        approach(lab,k)
        p.say(name+"，今天有什么委托")
        info=v.page("街坊手帖")
    assert name in str(info["title"]) and title in str(info["body"]),(k,labels(info))
    assert any(w.startswith(("读信 ·","听听前情")) for w in labels(info)),k
    press(v,info,"交付 ")
    quote=v.page("当面核对")
    assert "确认交付" in labels(quote),(k,labels(quote))
    press(v,quote,"确认交付")
    receipt=v.page("交易回执")
    u=saved(lab)[0]
    assert amount(lab,raw.lower())==0 and u["deliveries"]==index
    c=town(lab)
    assert c["made"][k]==1 and c["reserves"][k]==2*output
    assert u["slips"][k]["bought"] is False and u["slips"][k]["issuer"]==k
    have=u["pocket"].get("EMERALD",0)
    assert have==take["coins"],(k,have,take["coins"])
    if have<sale["coins"]:give(lab,"emerald",sale["coins"]-have)
    approach(lab,k)
    press(v,receipt,"再看一眼")
    press(v,v.page("街坊手帖"),"购买 ")
    quote=v.page("当面核对")
    assert "确认购买" in labels(quote),(k,labels(quote))
    press(v,quote,"确认购买")
    receipt=v.page("交易回执")
    c=town(lab)
    u=saved(lab)[0]
    assert c["sales"]==c["deliveries"]==index and c["reserves"][k]==output
    assert u["esteem"][k]==2 and u["pocket"][item]==output
    assert u["pocket"].get("EMERALD",0)==0 and amount(lab,"emerald")==0
    assert u["slips"][k]["bought"] is True and u["slips"][k]["coins"]==sale["coins"]
    approach(lab,k)
    press(v,receipt,"顺路 · "+PARCEL[k][0])
    terms=v.page("顺路托付")
    assert CAST[friend][0] in str(terms["body"]) and PARCEL[k][3] in str(terms["body"])
    assert "暂不接" in labels(terms)
    press(v,terms,"暂不接")
    fresh=v.page("街坊手帖")
    press(v,fresh,"公会单 · ")
    order=v.page("查看条件")
    assert PATRON[k] in str(order["body"])
    assert not u["active"] and not u.get("field")
    # Withdraw through the personal account UI to catch unstackable outputs and name mistakes.
    if k in ISLAND:
        # The sky handbook tracks its own dimension. Use the guild button on the job.
        press(v,order,"返回公会")
    else:
        # Look away from the exclamation mark first. F on a marker opens its story.
        p._send(0x20,struct.pack(">ffB",68.,44.,1))
        time.sleep(.47)
        p._send(0x29,b"\x07"+bytes(9)+b"\x02")
        press(v,v.page("行旅手册"),"任务指引")
        press(v,v.page("任务指引"),"冒险者公会")
    press(v,v.page("冒险者公会"),"个人箱")
    vault=v.page("个人箱")
    options=[s for s in labels(vault) if "×" in s]
    assert len(options)==1,(k,labels(vault))
    press(v,vault,options[0])
    p.wait("已领取")
    empty=v.page("个人箱")
    assert not any("×" in s for s in labels(empty)),(k,labels(empty))
    assert amount(lab,item.lower())==output,(k,item,output)
    if k!="vera":
        yard.send(lab,"clear QdCity minecraft:"+item.lower()+" "+str(output),"Removed|Cleared")
        assert amount(lab,item.lower())==0
    assert not saved(lab)[0]["pocket"]
    print("PASS COUNTER",k,name,n,raw,output,item,PARCEL[k][0],flush=True)


def resume(lab,prior):
    """A real restart, then collect a declined handoff on the island without changing the date."""
    from torch import grid
    loaded(lab)
    p,v=t.enter(lab,again=True)
    u=saved(lab)[0]
    assert u["slips"]==prior["slips"] and u["esteem"]==prior["esteem"] and not u["active"]
    assert amount(lab,"blue_dye")==4
    print("PASS restart at home with",len(u["slips"]),"unclaimed receipts and 4 blue dye",flush=True)
    with sky._observe(lab,p) as (wire,_):
        wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
        # Only first-time visitors arrive on the south bridge. Returning accounts land in the plaza.
        wire.arrive(lab,"sky",sky.SKY,sky.PLAZA)
        def call(k):
            name,slot,at=ISLAND[k]
            sky._warp(lab,wire,slot,name,at)
            time.sleep(1.45)
            p.say(name+"，小票的事")
        call("vera")
        offer=v.page("顺路托付")
        assert PARCEL["vera"][0] in str(offer["body"])
        press(v,offer,"做蓝色染料")
        v.page("往来书")
        a=saved(lab)[0]["active"]["vera"]
        assert a["relay"]["receipt"]==prior["slips"]["vera"] and a["position"]==0
        assert a["relay"]["recipient"]=="linxi"
        call("linxi")
        press(v,v.page("往来书"),"确认交给林汐")
        v.page("往来书")
        assert amount(lab,"blue_dye")==0 and saved(lab)[0]["active"]["vera"]["position"]==1
        # Use the normal player crafting grid, then confirm the distinct result survived.
        yard.send(lab,"item replace entity QdCity hotbar.0 with lapis_lazuli","Replaced|Set|replaced")
        time.sleep(.4)
        for slot in (36,1):grid(v,slot)
        grid(v,0,1)
        assert amount(lab,"blue_dye")==1 and amount(lab,"lapis_lazuli")==0
        assert saved(lab)[0]["active"]["vera"]["position"]==2
        time.sleep(1.45)
        p.say("林汐，我回来了")
        press(v,v.page("往来书"),"听林汐说")
        v.page("往来书")
        assert saved(lab)[0]["active"]["vera"]["position"]==3
        call("vera")
        reply=v.page("往来书")
        press(v,reply,"听薇拉说")
        end=v.page("顺路  /  回条")
        assert PARCEL["vera"][-2] in str(end) and PARCEL["vera"][-1]==a["steps"][2]["line"]
        press(v,reply,"听薇拉说")
        time.sleep(.6)
        after=saved(lab)[0]
        assert not after["active"] and after["relays"]==1 and after["referral"]=="linxi"
        assert after["pocket"]["EMERALD"]==prior["slips"]["vera"]["coins"]+1 and v.pages.empty()
        assert after["slips"]=={k:x for k,x in prior["slips"].items() if k!="vera"}
        assert after["fame"]-prior["fame"]==a["relay"]["fame"] and town(lab)["handoffs"]==["linxi"]
        print("PASS 星点的背面, 4 delivered, 1 ground from lapis, one reply and one referral",flush=True)
        wire.arrive(lab,"sky back",sky.HOME,sky.DEPARTURE)
    depart(lab,p,0)


def main():
    area="all"
    if "--area" in sys.argv:
        i=sys.argv.index("--area")
        area=sys.argv[i+1]
        del sys.argv[i:i+2]
    wanted=[k for k in SHOPS if area in ("all",k,CAST[k][1],
            "sky" if k in ISLAND else "dock" if CAST[k][1]=="百工渡" else "towns")]
    if not wanted:raise ValueError("unknown test area")
    args=yard.base.options()
    lab,_=prepare(args)
    assert lab.home.resolve().parent==args.cache and lab.home.name.startswith("qd-")
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            lab.send("weather clear")
            lab.send("time set 2000")
            done=[]
            def check(k):
                one(lab,p,v,k,len(done)+1)
                done.append(k)
            for district,x in TOWNS.items():
                group=[k for k in wanted if CAST[k][1]==district]
                if not group:continue
                here(lab,p,x)
                for k in group:check(k)
            dock=[k for k in wanted if CAST[k][1]=="百工渡"]
            if dock:
                yard.command(p,"go","驿站抵达 · 百工渡")
                yard.until(lab,yard.active,25,"all dockside stores")
                for k in dock:check(k)
            if any(k in ISLAND for k in wanted):
                with sky._observe(lab,p) as (wire,_):
                    wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
                    wire.arrive(lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
                    for k,(name,slot,at) in ISLAND.items():
                        if k in wanted:
                            sky._warp(lab,wire,slot,name,at)
                            check(k)
                    wire.arrive(lab,"sky back",sky.HOME,sky.DEPARTURE)
            assert len(done)==len(wanted) and set(done)==set(wanted)
            u=saved(lab)[0]
            c=town(lab)
            assert not u["active"] and not u.get("field") and len(u["slips"])==len(done)
            assert len(c["exchanged"])==2*len(done) and set(c["exchanged"].values())=={1}
            depart(lab,p,0)
            print("PASS ALL",area,len(done),"orders",2*len(done),flush=True)
        if "vera" in done:
            with lab.run():resume(lab,u)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
