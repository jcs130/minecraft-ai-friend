"""Skill safety and attribution. Synthetic players with no OP. Ordinary dialog, gesture and attack packets."""
from worksite import *
from party import health,hit
import uuid


def courses(v):
    press(v,roster(v),"研修簿")
    return v.page("研修簿")


def enroll(lab,p,v,role,title):
    travel(lab,p.name,(-44,75,-14))
    press(v,courses(v),role)
    press(v,v.page("确认选修"),"确认选修")
    page=v.page("快捷施展")
    assert role in str(page["body"])
    sign(v,"手艺与师承",title)
    lab.send("gamerule minecraft:natural_health_regeneration false")
    lab.send("weather clear")
    travel(lab,p.name,(86,171,101))
    yard.send(lab,"fill 80 169 96 95 169 111 stone","Successfully filled")
    travel(lab,p.name,(86,170,101))
    print("PASS enrolled and signed",role,title,flush=True)


def turn(p,yaw=0,pitch=0):
    p._guard()
    p._send(0x0d)
    p._send(0x1f,struct.pack(">dddffB",86.5,170.,101.5,yaw,pitch,1))
    p._send(0x0d)
    time.sleep(.16)


def gesture(p):
    p._guard()
    p._send(0x2B,b"\x20")
    time.sleep(.15)
    p._send(0x29,b"\x07"+bytes(9)+b"\x04")
    time.sleep(.15)
    p._send(0x2B,b"\x00")
    time.sleep(.15)


def dummy(lab,z=103,hp=1):
    cmd=f'summon husk 86.5 170 {z+.5} '+'{NoAI:1b,Silent:1b,PersistenceRequired:1b,Health:'+str(hp)+'.0f,Tags:["qd_lesson"]}'
    yard.send(lab,cmd,"Summoned")
    time.sleep(.34)
    tag="@e[tag=qd_lesson,limit=1]"
    line=yard.send(lab,"data get entity "+tag+" UUID","has the following")
    arr=re.search(r"\[I;\s*([-,\d\s]+)\]",line)
    return tag,uuid.UUID(bytes=struct.pack(">4i",*[int(i) for i in arr.group(1).split(",")]))


def fighter(lab,p,v):
    locked=card(v,"手艺与师承","剑路初试")
    assert "签下委托" not in str(locked["actions"])
    enroll(lab,p,v,"剑士","剑路初试")
    hold(lab,"stone_sword")
    turn(p)
    for i in range(3):
        tag,target=dummy(lab)
        hit(v,target)
        yard.require_count(lab,"@e[tag=qd_lesson]",0)
    field(lab,1)
    print("PASS three direct 777 melee finishes, next step parry",flush=True)
    tag,target=dummy(lab,hp=20)
    for k in range(2):
        if k:time.sleep(12.15)
        turn(p)
        gesture(p)
        if not k:
            gesture(p)
            p.wait("再等")
        before=health(lab,"QdCity")
        yard.send(lab,f"damage QdCity 5 minecraft:mob_attack by {tag}","damage|Damaged")
        p.wait("正面格挡生效")
        after=health(lab,"QdCity")
        assert abs(before-after-2)<.1,(before,after)
    field(lab,2)
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"签收报酬")
    v.page("回信")
    u=saved(lab)[0]
    assert {"sword_parry","sword_arc"}.issubset(u["lessons"])
    assert "签下委托" in str(card(v,"手艺与师承","剑士同行之路")["actions"])
    assert "签下委托" not in str(card(v,"手艺与师承","星流双剑")["actions"])
    print("PASS two guarded hits, measured HP, cooldown, next lesson unlocked only",flush=True)


def magic(lab,p,v):
    enroll(lab,p,v,"星术师","法师")
    hold(lab,"amethyst_shard")
    turn(p)
    tag,target=dummy(lab)
    hit(v,target)
    hit(v,target)
    assert field(lab,0)["points"]==0
    yard.require_count(lab,"@e[tag=qd_lesson]",0)
    for i in range(3):
        if i:time.sleep(3.95)
        tag,target=dummy(lab)
        turn(p)
        gesture(p)
        p.wait("星标亮起")
        hit(v,target)
        hit(v,target)
        yard.require_count(lab,"@e[tag=qd_lesson]",0)
    field(lab,1)
    print("PASS unmarked kill ignored, 3 stars live with 3 independent defeats",flush=True)
    from routes import nether
    nether(lab,p,v,True)


def medic(lab,p,v):
    q,w=t.enter(lab,"QdOther",2)
    enroll(lab,p,v,"药师","灯火同行")
    travel(lab,q.name,(86,170,104))
    hold(lab,"honey_bottle")
    turn(p)
    tag,target=dummy(lab,z=99,hp=20)
    yard.send(lab,f"damage QdOther 8 minecraft:mob_attack by {tag}","damage|Damaged")
    before=health(lab,q.name)
    gesture(p)
    p.wait("先请对方")
    assert health(lab,q.name)==before
    def permission():
        press(w,courses(w),"同伴照护")
        press(w,w.page("允许 QdCity"),"允许 QdCity")
        w.page("研修簿")
        p.wait("同意你")
    permission()
    gesture(p)
    p.wait("实际恢复")
    assert health(lab,q.name)==before+4
    press(w,courses(w),"同伴照护")
    press(w,w.page("立即撤销"),"立即撤销")
    w.page("同伴照护")
    gesture(p)
    p.wait("先请对方")
    assert health(lab,q.name)==before+4
    permission()
    for i in range(5):
        if i in (1,3):yard.send(lab,f"damage QdOther 8 minecraft:mob_attack by {tag}","damage|Damaged")
        time.sleep(5.1)
        gesture(p)
        p.wait("实际恢复")
    assert health(lab,q.name)==before+8
    book=next(u for u in saved(lab) if u.get("field"))
    assert book["aided"]==24 and book["field"]["stage"]==1
    yard.send(lab,"damage QdOther 5 minecraft:generic","damage|Damaged")
    gesture(p)
    p.wait("没有可照护的怪物伤")
    assert health(lab,q.name)==before+3
    depart(lab,q,1)
    print("PASS consent, withdrawal, real 24 HP over six casts, other damage excluded",flush=True)


if __name__=="__main__":
    func=fighter
    for flag,callback in (("--medic",medic),("--magic",magic)):
        if flag in sys.argv:
            sys.argv.remove(flag)
            func=callback
    local(func)
