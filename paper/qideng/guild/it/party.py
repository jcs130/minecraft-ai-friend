"""Normal 777 physical hit versus outsider. No statistics by admin command."""
from expeditions import *
from village import _varint
import uuid


def point(lab,level=1):
    tag="@e[tag=qd_test_first,limit=1]"
    yard.send(lab,"tag @e[tag=qd_guild_wave,limit=1] add qd_test_first","Added tag")
    yard.send(lab,"data merge entity "+tag+" {NoAI:1b,Silent:1b}","Modified")
    yard.send(lab,f"tp {tag} -39.5 {SITES[0]['rooms'][level-1]['center'][1]} -61.5","Teleported")
    time.sleep(.5)
    line=yard.send(lab,"data get entity "+tag+" UUID","has the following")
    arr=re.search(r"\[I;\s*([-,\d\s]+)\]",line)
    return tag,uuid.UUID(bytes=struct.pack(">4i",*[int(i) for i in arr.group(1).split(",")]))


def health(lab,tag):
    line=yard.send(lab,"data get entity "+tag+" Health","has the following")
    return float(re.search(r": ([0-9.]+)f",line).group(1))


def hit(v,target):
    v.peer._guard()
    v.peer._send(0x01,_varint(v.window.entities[target]))
    time.sleep(.72)


def board(lab,expected):
    deadline=time.monotonic()+9
    while time.monotonic()<deadline:
        time.sleep(.55)
        line=yard.send(lab,"data get entity @e[tag=qd_tower_board,limit=1] text",
                       "has the following|No entity|No targets",8)
        if expected in line:
            assert "QdCity" not in line and "QdOther" not in line
            yard.require_count(lab,"@e[tag=qd_tower_board]",1)
            print("PASS tower notice",expected,flush=True)
            return
    raise AssertionError(("tower notice",expected))


def team(lab):
    p,v=t.enter(lab)
    q,w=t.enter(lab,"QdOther",2)
    v.pack(True)
    w.pack(False)
    artificial(lab,p.name)
    artificial(lab,q.name)
    s=SITES[0]
    travel(lab,q.name,(-49,91,-48))
    board(lab,"可登塔")
    press(v,open_station(lab,p,v,s),"独自出发")
    expect(lab,runs=1,mobs=3)
    board(lab,"登塔中")
    travel(lab,q.name,s["rooms"][0]["center"])
    tag,body=point(lab)
    before=health(lab,tag)
    hit(w,body)
    assert health(lab,tag)==before,"outsider interference"
    hit(v,body)
    assert health(lab,tag)<before,"ordinary attack not applied"
    time.sleep(.25)
    fight(lab)
    p.wait("结算 · ")
    assert len(saved(lab))==1
    page=menu(v,"同行","trial")
    press(v,page,"离开本次")
    press(v,v.page("收队"),"确认离队")
    expect(lab,runs=0,mobs=0)
    print("PASS actual 777 outsider denied, ordinary hit verified with server HP, solo reward private",flush=True)
    party=open_station(lab,p,v,s)
    press(v,party,"发起组队")
    leader=v.page("确认出发")
    expect(lab,runs=1,members=1,mobs=0)
    board(lab,"组队中  1 / 4")
    recruit=open_station(lab,q,w,s)
    press(w,recruit,"加入队伍")
    expect(lab,runs=1,members=2,mobs=0)
    board(lab,"组队中  2 / 4")
    press(v,leader,"确认出发")
    expect(lab,runs=1,members=2,mobs=3)
    tag,body=point(lab)
    hp=health(lab,tag)
    hit(w,body)
    assert health(lab,tag)<hp
    time.sleep(.25)
    fight(lab)
    p.wait("结算 · ")
    q.wait("结算 · ")
    states=inspect(lab,lambda rows:len(rows)==2 and all("cooperation_basic" in x["certificates"] for x in rows))
    assert sorted(x["marks"]["trial/1"] for x in states)==[1,2]
    assert all(x["pocket"]["COPPER_INGOT"]==2 for x in states),"daily item duplication"
    press(v,menu(v,"同行","trial"),"继续前行")
    expect(lab,runs=1,members=2,mobs=4)
    depart(lab,q,1)
    expect(lab,runs=1,members=1,mobs=4)
    depart(lab,p,0)
    expect(lab,runs=0,members=0,mobs=0,tickets=0)
    yard.require_count(lab,TARGET,0)
    print("PASS physical opt-in group, two confirmed contributors, daily cap, disconnect releases final arena",flush=True)


if __name__=="__main__":
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            team(lab)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)
