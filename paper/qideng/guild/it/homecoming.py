"""Seven chapters from an unsigned letter to a real city contribution. Only ephemeral lab worlds."""
from challenges import reach,leave
from rotation import *
from pathlib import Path

PEOPLE={line.split('"')[1].split('|')[0]:line.split('"')[1].split('|')[1:4]
        for line in (ROOT/"society/src/main/resources/people.yml").read_text("utf8").splitlines() if line.startswith('  - "')}
STAFF={"alia":("阿莉娅",(-44,75,-14)),"qiyue":("祁岳",(-40,91,-66))}
ECHO={row[0]:row[1:] for line in (ROOT/"guild/src/main/resources/echoes.tsv").read_text("utf8").splitlines()
      if line and not line.startswith("#") for row in [line.split("|")]}


def story(lab):
    return saved(lab)[0]["serialStory"]


def check(lab,n,i):
    r=story(lab)
    assert (r["chapter"],r["part"])==(n,i),(n,i,r["chapter"],r["part"],len(r["pages"]))
    return r


def open_book(v):
    press(v,menu(v,"冒险者公会"),"七盏归灯")
    return v.page("七盏归灯")


def meet(lab,p,v,person):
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
    else:
        name,_,town=PEOPLE[person]
        if town=="百工渡":
            yard.command(p,"go","驿站抵达 · 百工渡")
            yard.until(lab,yard.active,25,"on duty")
            tag="qd_pier_"+person
            yard.send(lab,f"execute at @e[tag={tag},limit=1] run tp QdCity ~ ~ ~","Teleported QdCity")
        else:
            here(lab,p,{"杉岚宿":-112,"云津里":0,"白石镇":112}[town])
            if person.startswith("s"):
                tag=f"qd_worker_{person[1]}_{person[2]}"
                yard.send(lab,f"execute at @e[tag={tag},limit=1] run tp QdCity ~ ~ ~","Teleported QdCity")
            else:visit(lab,person)
    return ask(v,name,"接着说说归灯吧","七盏归灯")


def say(lab,p,v,person,press_label="接着听"):
    n=len(story(lab)["pages"])
    options=meet(lab,p,v,person)
    press(v,options,press_label)
    result=v.page("七盏归灯")
    if len(story(lab)["pages"])==n:
        p.wait("这页已替你留好",3)
        print("PASS contact lost before callback; unchanged; approach again",person,flush=True)
        press(v,meet(lab,p,v,person),press_label)
        result=v.page("七盏归灯")
    assert len(story(lab)["pages"])==n+1
    return result


def prologue(lab,p,v,other):
    artificial(lab)
    lab.send("time set 1000")
    lab.send("weather clear")
    options=meet(lab,p,v,"alia")
    one,two=("查蜡印","认绳结") if other else ("认绳结","查蜡印")
    travel(lab,p.name,(-40,91,-66))
    press(v,options,one)
    assert "寻找阿莉娅" in str(v.page("七盏归灯")) and not any(u["serialStory"]["pages"] for u in saved(lab))
    p.wait("这页已替你留好")
    options=meet(lab,p,v,"alia")
    print("PASS away from speaker, choice not consumed, guidance reopened",flush=True)
    press(v,options,one)
    v.page("七盏归灯")
    press(v,options,two)
    time.sleep(.4)
    assert check(lab,1,1)["first"]==(2 if other else 1) and v.pages.empty()
    travel(lab,p.name,(-52,75,-12))
    time.sleep(.7)
    v.window.click(p,t._single(lab,"qd_issue_read"),False)
    press(v,v.page("翻到那一夜"),"翻到那一夜")
    v.page("七盏归灯")
    lead="r03" if other else "r02"
    say(lab,p,v,lead)
    say(lab,p,v,"r01","收好这一页")
    check(lab,2,0)
    print("PASS first testimony, physical stand, replay refused",lead,flush=True)
    say(lab,p,v,"r02")
    say(lab,p,v,"r03")
    here(lab,p,112)
    visit(lab,"r10")
    give(lab,"wheat",12)
    if other:give(lab,"emerald",10)
    page=ask(v,"阿禾")
    press(v,page,"购买 面包" if other else "交付 小麦")
    choice="确认购买" if other else "确认交付"
    press(v,v.page(choice),choice)
    v.page("交易回执")
    r=check(lab,2,3)
    assert r["merchant"]=="r10" and ("面包" if other else "小麦") in r["cargo"]
    say(lab,p,v,"r10")
    say(lab,p,v,"r09","收好这一页")
    check(lab,3,0)
    print("PASS actual shop receipt became testimony",r["cargo"],flush=True)
    say(lab,p,v,"qiyue")
    expeditions.run(lab,p,v,SITES[0],0,3)
    check(lab,3,2)
    say(lab,p,v,"qiyue")
    say(lab,p,v,"r05","收好这一页")
    r=check(lab,4,0)
    print("PASS floor 3, two map halves, pinned site",r["visits"][0],flush=True)

if __name__=="__main__" and "--early" in sys.argv:
    sys.argv.remove("--early")
    local(lambda lab,p,v:prologue(lab,p,v,False))
    sys.exit(0)

def discovery(lab,p,v,i):
    r=story(lab)
    ident=r["visits"][i]["site"]
    site=next(s for s in SITES if s["id"]==ident)
    travel(lab,p.name,site["gate"])
    press(v,open_station(lab,p,v,site) if not i else open_book(v),"对照路标")
    v.page("七盏归灯")
    expeditions.run(lab,p,v,site,0)
    speaker,_,_,clue,_=ECHO[ident]
    current=story(lab)
    assert current["pages"][-1]["reply"]==clue
    print("PASS all rooms, specific clue, next witness",ident,speaker,flush=True)
    say(lab,p,v,speaker,"收好这一页" if i else "接着听")


def return_home(lab,p,v,other):
    # Persistent effects survive the restart. Remove only this synthetic player's test effects.
    yard.send(lab,"effect clear QdCity","Removed|Cleared|doesn.t have|no effects")
    artificial(lab)
    lab.send("time set 1000")
    lab.send("weather clear")
    say(lab,p,v,"r05")
    discovery(lab,p,v,0)
    say(lab,p,v,"r05")
    say(lab,p,v,"alia","收好这一页")
    check(lab,5,0)
    say(lab,p,v,"qiyue")
    check(lab,5,1)
    dock=reach(lab,p,v,7)
    check(lab,5,2)
    press(v,dock,"归灯")
    press(v,v.page("翻看杯底"),"翻看杯底")
    v.page("七盏归灯")
    check(lab,5,3)
    leave(lab,v,menu(v,"灯火驿站","trial"))
    say(lab,p,v,"qiyue","查清谁" if other else "替他守")
    host="s24" if other else "r09"
    say(lab,p,v,host,"收好这一页")
    r=check(lab,6,0)
    assert r["visits"][0]["site"]!=r["visits"][1]["site"]
    print("PASS cup proof in current 7th station, decision, distinct second destination",r["visits"][1],flush=True)
    say(lab,p,v,host)
    travel(lab,p.name,(-44,75,-14))
    page=pick(v,"筹备","千灯花礼")
    give(lab,"poppy",8)
    press(v,page,"确认交付")
    press(v,v.page("签收报酬"),"签收报酬")
    v.page("已结算")
    assert check(lab,6,2)["sender"]=="sheep"
    say(lab,p,v,"sheep")
    discovery(lab,p,v,1)
    check(lab,7,0)
    say(lab,p,v,"qiyue")
    press(v,open_station(lab,p,v,SITES[0]),"改从驿站")
    press(v,v.page("改从一层"),"独自出发")
    press(v,v.page("灯火驿站"),"继续前行")
    for i in (8,9,10):
        room(lab,SITES[0],0,i)
        options=menu(v,"同行","trial")
        if i<10:press(v,options,"继续前行")
    leave(lab,v,options)
    check(lab,7,2)
    say(lab,p,v,"r03" if other else "r02")
    options=say(lab,p,v,"alia")
    prize="BREAD" if other else "TORCH"
    before=town(lab)["stocks"].get(prize,0)
    old=saved(lab)[0]
    press(v,options,"送回末班船" if other else "挂在低檐下")
    end=v.page("尾声")
    assert ("末班船捎来" if other else "街坊送来") in str(end)
    press(v,options,"挂在低檐下" if other else "送回末班船")
    time.sleep(.5)
    r=check(lab,8,0)
    assert len(r["pages"])==35 and r["ending"]==(2 if other else 1) and v.pages.empty()
    final=saved(lab)[0]
    assert final["pocket"]["LANTERN"]==old["pocket"].get("LANTERN",0)+1
    assert final["fame"]==old["fame"]+16 and town(lab)["stocks"][prize]==before+(4 if other else 8)
    assert town(lab)["lamps"]=={**{"chapter"+str(i):1 for i in range(1,8)},("convoy" if other else "lantern"):1}
    press(v,end,"回看证词")
    page=v.page("归灯  /  证词")
    assert "收件人" in str(page)
    press(v,page,"下一页")
    v.page("归灯  /  证词")
    assert saved(lab)[0]["fame"]==final["fame"]
    print("PASS 35 scenes across 7 chapters, 7 public lamps, private history, final reward once",prize,flush=True)

def seven():
    other="--by-sea" in sys.argv
    if other:sys.argv.remove("--by-sea")
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            prologue(lab,p,v,other)
            depart(lab,p,0)
            yard.send(lab,"save-all flush","Saved the game",65)
        first=story(lab)
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab,again=True)
            assert story(lab)==first
            print("PASS restart exact story restored",flush=True)
            return_home(lab,p,v,other)
            depart(lab,p,0)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":seven()
