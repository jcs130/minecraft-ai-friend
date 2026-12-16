"""Authenticated, ordinary 777 players on a fresh lab. No operator roles or public connections."""
from pathlib import Path
import queue
import sys,time,sqlite3,uuid,hashlib
BASE=Path(__file__).resolve().parents[2]
sys.path[:0]=[str(BASE/"guild/it"),str(BASE/"society/it")]
import village as t
from village import yard
from homestead import follow_world, preview, arrived, row, isblock, ask, assert_items, press, pick, depart

def partner(lab,p):
    file=lab.home/"plugins/QidengAgents/partners.sqlite"
    key=str(uuid.UUID(bytes=hashlib.md5(("OfflinePlayer:"+p.name).encode()).digest(),version=3))
    with sqlite3.connect(file.as_uri()+"?mode=ro",uri=True) as db:
        got=db.execute("SELECT actor,active,role,alias FROM partners WHERE owner=?",(key,)).fetchall()
        assert len(got)==1
        return got[0]

def move(lab,p,at):
    yard.send(lab,"execute in qideng:homestead run tp "+p.name+" "+at,"Teleported "+p.name)
    time.sleep(1.4)

def plant(lab,at,what):
    yard.send(lab,"execute in qideng:homestead run setblock "+at+" minecraft:"+what,"Changed|Successfully|Could not set")

def field(lab,p,v):
    panel=ask(v,"伙伴","我的伙伴")
    assert "同行手记" in str(panel)
    work=pick(v,panel,"工作模式","工作模式")
    assert "照料菜畦" in str(work),str(work["body"])[:460]
    side=pick(v,work,"照料菜畦","菜畦小帮手")
    press(v,side,"开始照料")
    p.wait("照料这片菜畦")

def box_items(lab):
    raw=yard.send(lab,"execute in qideng:homestead run data get block 8 65 27 Items","has the following|empty")
    # Compare the NBT, never the timestamped server log prefix.
    return raw.split("data: ",1)[-1].strip()

def receipt(p,marker,seconds):
    # Synthetic client only. Report which rejection was received, never log arbitrary packets.
    deadline=time.monotonic()+seconds
    markers=("这次搬运已经停止","旧箱已更换","先靠近我","箱子被换过","请留在能看见","先在自家院内指定箱子",
        "重新打开手册","行囊已经变了","没有指定的普通材料","行囊装不下","先核对伙伴手册",
        "这次工作停止了","没动","材料凑不齐","刚有变化","合上行囊","拿到了","我去拿一份")
    observed=[]
    while time.monotonic()<deadline:
        try:kick,text=p._events.get(timeout=max(0,deadline-time.monotonic()))
        except queue.Empty:break
        assert not kick
        if marker in text:return
        observed.extend(tag for tag in markers if tag in text)
    raise AssertionError((marker,observed))

def bin_test(lab,p,v,q,w):
    from satchel import stored
    actor=partner(lab,p)[0]
    assert stored(lab,actor)[1]=="HARVEST"
    assert_items(lab,p,"carrot",0)
    plant(lab,"8 65 27","chest[facing=north]")
    move(lab,p,"8.5 65 24.5 0 20")
    p.command("partner recall")
    time.sleep(1.6)
    block=ask(v,"伙伴 仓库","家用箱子")
    press(v,block,"指定眼前的箱子")
    p.wait("记下这只家用箱")
    block=ask(v,"伙伴 仓库","家用箱子")
    press(v,block,"农产入库")
    p.wait("件农产放进指定箱",19)
    got=box_items(lab)
    assert "minecraft:carrot" in got and stored(lab,actor)[3]==1,got
    assert_items(lab,p,"carrot",0)
    print("PASS owner has no crop, own partner carried real crop to a single authorized chest",flush=True)
    yard.send(lab,"execute in qideng:homestead run item replace block 8 65 27 container.5 with minecraft:wheat 10","Replaced|Set")
    block=ask(v,"partner bin","家用箱子")
    cook=pick(v,block,"准备一份面包","合成清单")
    assert "小麦 ×3" in str(cook),str(cook["body"])[:350]
    press(v,cook,"领料并做一份")
    receipt(p,"做好了 面包",33)
    got=box_items(lab)
    record=stored(lab,actor)
    assert "minecraft:wheat" in got and "count: 7" in got and record[2]==record[4]==1,(got,record)
    assert_items(lab,p,"bread",0)
    print("PASS planned bread, exact deficit of three, one actual craft, no owner item",flush=True)
    yard.send(lab,"execute in qideng:homestead run item replace block 8 65 27 container.5 with minecraft:wheat 10","Replaced|Set")
    block=ask(v,"partner bin","家用箱子")
    choose=pick(v,block,"取一份原料","想拿哪种材料")
    press(v,choose,"取小麦")
    receipt(p,"拿到了 小麦",18)
    got=box_items(lab)
    assert "minecraft:wheat" in got and "count: 2" in got and "carrot" in got and stored(lab,actor)[4]==2,got
    assert_items(lab,p,"wheat",0)
    print("PASS take eight of ten, separate materials preserved",flush=True)
    move(lab,q,"8.5 65 24.5 0 20")
    time.sleep(2.5)
    visitor=ask(w,"伙伴 仓库","家用箱子")
    press(w,visitor,"指定眼前的箱子")
    q.wait("自己家的院内")
    check=box_items(lab)
    assert check==got,(got,check)
    print("PASS visitor cannot designate the owner's own chest",flush=True)
    move(lab,q,"18.5 65 24.5 0 0")
    plant(lab,"8 65 27","air")
    plant(lab,"8 65 27","chest[facing=north]")
    yard.send(lab,"execute in qideng:homestead run item replace block 8 65 27 container.5 with minecraft:wheat 10","Replaced|Set")
    block=ask(v,"partner bin","家用箱子")
    choose=pick(v,block,"取一份原料","想拿哪种材料")
    press(v,choose,"取小麦")
    p.wait("先在自家院内指定箱子")
    assert stored(lab,actor)[4]==2 and "10" in box_items(lab)
    print("PASS replacement at same position does not inherit permission",flush=True)
    move(lab,p,"9.5 65 29.5 -45 24")
    p.command("partner recall")
    time.sleep(3)
    book=ask(v,"伙伴 合成","伙伴工坊")
    assert "工作台就绪" in str(book),str(book["body"])[:340]
    plan=pick(v,book,"看伙伴建议","合成清单")
    assert "面包" in str(plan)
    press(v,plan,"做一份")
    p.wait("做好了 面包")
    assert stored(lab,actor)[2]==2
    assert_items(lab,p,"bread",0)
    print("PASS field to chest to a workbench using no owner inventory",flush=True)

def run(lab,udp):
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p,v=t.enter(lab)
            q,w=t.enter(lab,"QdOther",2)
            follow_world(p);follow_world(q)
            time.sleep(1.2)
            a,b=partner(lab,p),partner(lab,q)
            assert a[0]!=b[0] and a[1]==b[1]==1
            yard.require_count(lab,"@e[tag=qd_private_companion]",2)
            print("PASS two authenticated players, separate automatic grants",flush=True)
            yard.send(lab,"gamerule minecraft:random_tick_speed 0","now set|set to")
            press(v,preview(v,"樱瓦小筑"),"确认入住并前往")
            p.wait("地契已收好")
            arrived(p)
            assert row(lab,p)[0]==0
            move(lab,p,"8.5 65 24.5 90 0")
            p.command("partner recall")
            time.sleep(5)
            yard.send(lab,"execute in qideng:homestead positioned 8 65 24 if entity @e[tag=qd_private_companion,distance=..8]")
            plant(lab,"3 65 24","carrots[age=7]")
            plant(lab,"4 65 25","carrots[age=3]")
            field(lab,p,v)
            p.wait("收好一株",22)
            isblock(lab,"3 65 24","carrots[age=0]")
            isblock(lab,"4 65 25","carrots[age=3]")
            page=ask(v,"partner","我的伙伴")
            assert "停止农活" in str(page)
            press(v,page,"停止农活")
            p.wait("这就跟上")
            print("PASS walks to crop, mature reset, unripe intact, stop",flush=True)
            page=ask(v,"伙伴","我的伙伴")
            journal=pick(v,page,"同行手记","同行手记")
            assert "胡萝卜 1" in str(journal)
            print("PASS private journal updated after observed harvest",flush=True)
            bin_test(lab,p,v,q,w)
            depart(lab,q,1)
            depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":run(*t.prepare(yard.base.options()))
