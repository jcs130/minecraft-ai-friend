"""Ordinary protocol-777 visitors build one real lot and share a field encounter.
The console supplies only travel, material, fixture health/strength and observations.
No quest, instance, wallet, day or victory flag is set through a command.
"""
import time,json,os,sqlite3,hashlib,uuid
from keepsake_it import fixture,loaded,t,yard
from market import artificial,depart,travel,press,amount,town
from party import hit,health
from expeditions import use

TAG="qideng_tide"

def phase(lab):
    return town(lab)["harbor"]

def page(lab,name):
    who=str(uuid.UUID(bytes=hashlib.md5(("OfflinePlayer:"+name).encode()).digest(),version=3))
    path=lab.home/"plugins/QidengGuild/guild.sqlite"
    with sqlite3.connect(path.as_uri()+"?mode=ro",uri=True) as db:
        row=db.execute("SELECT data FROM guild_v1 WHERE actor=?",(who,)).fetchone()
        return json.loads(row[0]) if row else {}

def stock(lab,p,kind,n):
    yard.send(lab,"give "+p.name+" minecraft:"+kind+" "+str(n),"Gave")
    time.sleep(.24)

def expect(lab,fn,seconds=15):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        got=phase(lab)
        if fn(got):return got
        time.sleep(.22)
    raise AssertionError(("unexpected phase",got))

def say(v,words,title=None):
    time.sleep(1.32)
    v.peer.say(words)
    return v.page(title or words)

def pick(v,menu,which,title):
    press(v,menu,which)
    return v.page(title)

def join(lab,p,v):
    tab=say(v,"雾礁讨伐")
    press(v,tab,"加入守潮")
    p.wait("你已加入")

def build(lab,p,v,q,w,observe=None):
    for peer in (p,q):
        artificial(lab,peer.name)
        travel(lab,peer.name,(-43 if peer==p else -44,75,-14))
    front=say(v,"阿莉娅，南岸现在缺什么","共建潮汐里")
    select=pick(v,front,"选瓦色","渡市瓦色")
    history=pick(v,select,"投赤瓦","共建工程簿")
    assert "赤瓦 1" in str(history)
    stock(lab,p,"oak_planks",32)
    stock(lab,p,"torch",4)
    stock(lab,q,"oak_planks",8)
    stock(lab,q,"cobblestone",18)
    stock(lab,q,"bread",6)
    left=pick(v,history,"回工地","共建潮汐里")
    right=say(w,"共建潮汐里")
    one=pick(v,left,"交橡木木板","共建交付")
    old=pick(w,right,"交橡木木板","共建交付")
    left=pick(v,one,"交 4 份","共建潮汐里")
    press(w,old,"交 1 份")
    q.wait("已经齐了")
    time.sleep(.35)
    assert amount(lab,"oak_planks")==0
    yard.send(lab,"clear QdOther minecraft:oak_planks 0","Found 8")
    assert phase(lab)["stores"]==dict(OAK_PLANKS=4)
    token=pick(v,left,"交火把","共建交付")
    done=pick(v,token,"交 1 份","共建潮汐里")
    press(v,token,"交 1 份")
    assert "交圆石" not in str(done["actions"])
    assert amount(lab,"torch")==0
    if observe:observe()
    right=pick(w,say(w,"潮汐里","共建潮汐里"),"交圆石","共建交付")
    pick(w,right,"交 3 份","共建潮汐里")
    h=expect(lab,lambda c:c["built"]==1 and c["building"]==-1,30)
    assert h["stores"]=={} and h["red"]==1
    for peer,size in ((p,5),(q,3)):
        record=page(lab,peer.name)
        assert record["harbor"]["gifts"]=={"1":size}
        assert record["harbor"]["credit"]==1
        assert not record["active"] and not record["completed"]
    print("PASS one world lot, vote, real 5+3 shares, no overwritten stale order or personal quest",flush=True)
    claim=say(v,"世界任务")
    after=pick(v,claim,"领取谢礼","世界任务")
    press(v,claim,"领取谢礼")
    time.sleep(.5)
    assert page(lab,p.name)["pocket"]=={"LANTERN":1,"EMERALD":5}
    press(v,after,"搭船去南岸")
    p.wait("到了潮汐里")
    time.sleep(1)
    yard.send(lab,"execute if block -40 63 120 minecraft:sea_lantern","Test passed")
    yard.send(lab,"execute if block -32 63 124 minecraft:air","Test passed")
    assert "渡市" in str(say(v,"世界任务"))
    menu=say(w,"雾礁讨伐")
    for i in range(2):
        check=pick(w,menu,"送干粮","雾礁补给")
        menu=pick(w,check,"交 3 面包","雾礁讨伐")
    assert phase(lab)["rations"]==2
    for i,(x,z) in enumerate([(-49,107),(-61,109),(-72,112)]):
        travel(lab,p.name,(x,64,z+1 if i<2 else z-1))
        time.sleep(.4)
        use(v,(x,64,z),"雾礁讨伐",3 if i<2 else 2)
        assert phase(lab)["buoys"]==(1<<(i+1))-1
    print("PASS all three actual lodestones, delivered six bread, two verified contributors",flush=True)

def battle(lab,p,v,q,w):
    travel(lab,p.name,(-70,64,111))
    travel(lab,q.name,(-70,64,126))
    join(lab,p,v)
    h=expect(lab,lambda c:c["health"]>0)
    tag="@e[tag="+TAG+",limit=1]"
    body=t._single(lab,TAG)
    initial=health(lab,tag)
    hit(w,body)
    assert health(lab,tag)==initial and phase(lab)["health"]==h["health"]
    travel(lab,p.name,(-70,64,122))
    time.sleep(1.2)
    hit(v,body)
    before=expect(lab,lambda c:0<c["health"]<h["health"],5)
    assert health(lab,tag)<initial
    # The outsider never earns a hit, even when standing next to the boss.
    assert page(lab,q.name)["harbor"]["damage"]==0
    press(v,say(v,"雾礁讨伐"),"离开队伍")
    p.wait("已经退到")
    time.sleep(.9)
    yard.require_count(lab,"@e[tag="+TAG+"]",0)
    assert phase(lab)==before
    print("PASS live impact, bystander denied, one dormant ledger",before["health"],flush=True)
    return before

def resume(lab,before):
    p,v=t.enter(lab,again=True)
    q,w=t.enter(lab,"QdOther",2,again=True)
    assert phase(lab)==before
    lab.send("gamerule minecraft:natural_health_regeneration false")
    yard.send(lab,"effect clear QdOther","Removed|Cleared|doesn.t have|no effects")
    for peer,side,x,z in ((p,v,-70,122),(q,w,-68,123)):
        travel(lab,peer.name,(x,64,z))
        join(lab,peer,side)
    time.sleep(1.1)
    yard.require_count(lab,"@e[tag="+TAG+"]",1)
    body=t._single(lab,TAG)
    assert phase(lab)["health"]==before["health"]
    deadline=time.monotonic()+19
    while health(lab,q.name)>=20 and time.monotonic()<deadline:time.sleep(.45)
    beforeAide=health(lab,q.name)
    assert 8<=beforeAide<20,beforeAide
    press(v,say(v,"雾礁讨伐"),"照料同伴")
    p.wait("你照料了")
    assert health(lab,q.name)>beforeAide
    assert page(lab,p.name)["harbor"]["restores"]==1
    print("PASS warning pulse reached a participant, nearby care restored health",beforeAide,flush=True)
    artificial(lab,q.name)
    for who in (p,q):yard.send(lab,"effect give "+who.name+" minecraft:strength 50 4 true","Applied|Gave|already")
    for i in range(33):
        hit(v if i%2==0 else w,body)
        if phase(lab)["defeated"]==1:break
    done=expect(lab,lambda c:c["defeated"]==1 and c["health"]==0)
    assert done["maximum"]==before["maximum"]
    yard.require_count(lab,"@e[tag="+TAG+"]",0)
    for player,side,building in ((p,v,False),(q,w,True)):
        a=say(side,"世界任务")
        claimed=pick(side,a,"领取谢礼","世界任务")
        assert "领取谢礼" not in str(claimed["actions"])
        press(side,a,"领取谢礼")
        time.sleep(.3)
        u=page(lab,player.name)
        assert u["pocket"]=={"EMERALD":8,"LANTERN":1,"PRISMARINE_SHARD":2},u["pocket"]
        assert u["harbor"]["damage"]>=1 and u["harbor"]["collected"]==1
        assert not u["active"] and not u["completed"]
    assert sum(page(lab,name)["harbor"]["damage"] for name in ("QdCity","QdOther"))==done["maximum"]
    print("PASS identical tide across full restart, sole body, two physical contributors, one reward each",flush=True)
    depart(lab,q,1)
    depart(lab,p,0)

def main():
    os.environ["QIDENG_TEST_TIDELINE"]="1"
    lab,udp=fixture(yard.base.options())
    print("TIDE LAB",lab.home.name,flush=True)
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            q,w=t.enter(lab,"QdOther",2)
            build(lab,p,v,q,w)
            before=battle(lab,p,v,q,w)
            depart(lab,q,1)
            depart(lab,p,0)
        with lab.run():
            loaded(lab)
            resume(lab,before)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
