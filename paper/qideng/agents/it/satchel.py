"""Physical items, packet clicks and cold restarts. Only a disposable Paper server on loopback."""
from companion_garden import *
from homestead import close
from checks import _empty, _watch
import struct

def stored(lab,actor):
    file=lab.home/"plugins/QidengAgents/partners.sqlite"
    with sqlite3.connect(file.as_uri()+"?mode=ro",uri=True) as db:
        found=db.execute("SELECT rev,last,made,shipped,taken,sha,pending FROM companion_bags WHERE actor=?",(actor,)).fetchone()
        assert found and found[-1] is None,found
        return found[:-1]

def bag(v):
    v.window.menu=None
    time.sleep(.38)
    v.peer.command("伙伴 行囊")
    end=time.monotonic()+5
    while v.window.menu is None and time.monotonic()<end:
        v.peer.check();time.sleep(.05)
    assert v.window.menu is not None,"no bag after request"
    time.sleep(.28)

def click(v,n,button=0,kind=0):
    v.peer._guard()
    w=v.window
    assert w.menu
    v.peer._send(0x12,t._varint(w.menu)+t._varint(w.state)+struct.pack(">hBBBB",n,button,kind,0,0))
    time.sleep(.38)
    v.peer.check()

def supply(lab,p,slot,kind,n):
    yard.send(lab,f"item replace entity {p.name} hotbar.{slot} with minecraft:{kind} {n}","Replaced|Set|Successfully|has been set")

def empty_controls(lab,p,v,actor):
    """After verifying all returns, empty this synthetic account for an exact protocol comparison."""
    before=stored(lab,actor)
    _empty(lab)
    def check(packet):
        _,contents=packet(0x12,v.window.menu)
        t._readint(contents)  # state ID
        assert t._readint(contents)==90
        # 54 top slots, 36 personal slots, one carried stack. Each empty stack is one zero byte.
        assert contents.read()==bytes(91),"unexpected item in empty bag, equipment, controls, player or cursor"
    with _watch(lab,p) as packet:
        bag(v)
        _,screen=packet(0x3c,v.window.menu)
        assert "行囊·末排 取放 穿戴 副手 自动".encode() in screen.read()
        check(packet)
    for slot in (45,46,47,48,36,41,0):
        # Start a fresh observer per confirmation, never reuse a queued opening snapshot.
        with _watch(lab,p) as packet:
            click(v,slot)
            check(packet)
    close(v)
    assert stored(lab,actor)==before
    print("PASS native inventory, every control slot and cursor empty after confirmations, no transfer",flush=True)

def use_bag(lab,p,v,actor):
    # The owner's two starter lanterns stay in storage. Transfer just the extra hotbar item.
    assert_items(lab,p,"lantern",2)
    supply(lab,p,0,"oak_log",2)
    supply(lab,p,1,"iron_helmet",1)
    supply(lab,p,2,"lantern",1)
    supply(lab,p,3,"red_shulker_box",1)
    bag(v)
    rev=stored(lab,actor)
    click(v,46)
    click(v,81)
    click(v,47)
    click(v,81)
    assert_items(lab,p,"oak_log",2)
    click(v,45)
    click(v,81,0,2)
    click(v,81,0,1)
    click(v,84)
    assert stored(lab,actor)==rev
    assert_items(lab,p,"red_shulker_box",1)
    click(v,81,1)
    assert_items(lab,p,"oak_log",1)
    click(v,82)
    click(v,83)
    assert_items(lab,p,"iron_helmet",0)
    assert_items(lab,p,"lantern",2)
    yard.send(lab,f"execute if items entity {p.name} hotbar.2 minecraft:lantern","Test failed")
    click(v,48)
    click(v,47)
    click(v,2)
    close(v)
    assert stored(lab,actor)[:2]==(5,"WEAR"),stored(lab,actor)
    print("PASS separate stock, denied nested and hotbar moves, right one, auto armor and offhand",flush=True)
    a=ask(v,"伙伴","我的伙伴")
    d=pick(v,a,"同行手记","同行手记")
    assert "装备 2 / 6" in str(d) and "行囊 1 / 36" in str(d)
    a=ask(v,"伙伴","我的伙伴")
    work=pick(v,a,"工作模式","工作模式")
    for label in ("行囊与装备","选择穿戴物品","选择副手物品","自行换装"):
        assert any(label in str(button["label"]) for button in work["actions"]),label
    m=pick(v,work,"伙伴工坊","伙伴工坊")
    r=pick(v,m,"看伙伴建议","合成清单")
    assert "做一份" in str(r)
    press(v,r,"做一份")
    p.wait("做好了 橡木")
    press(v,r,"做一份")
    assert stored(lab,actor)[:3]==(6,"CRAFT",1)
    assert_items(lab,p,"oak_log",1)
    assert_items(lab,p,"oak_planks",0)
    print("PASS one exclusive craft, no owner input, repeat click ignored",flush=True)

def run(lab,udp):
    try:
        with lab.run():
            p,v=t.enter(lab)
            q,w=t.enter(lab,"QdOther",2)
            time.sleep(1.7)
            a,b=partner(lab,p),partner(lab,q)
            assert a[0]!=b[0] and a[1]==b[1]==1
            assert stored(lab,a[0])[0]==stored(lab,b[0])[0]==0
            use_bag(lab,p,v,a[0])
            assert stored(lab,b[0])[0]==0
            q.command("伙伴 off")
            q.wait("已暂停伙伴随行")
            depart(lab,q,1)
            depart(lab,p,0)
            before=stored(lab,a[0])
        with lab.run():
            p,v=t.enter(lab,again=True)
            q,w=t.enter(lab,"QdOther",2,again=True)
            time.sleep(1.5)
            assert partner(lab,p)==a and partner(lab,q)[0]==b[0] and not partner(lab,q)[1]
            assert stored(lab,a[0])==before
            yard.require_count(lab,"@e[tag=qd_private_companion]",1)
            bag(v)
            click(v,36)
            click(v,41)
            for i in range(3):click(v,i)
            close(v)
            assert_items(lab,p,"oak_planks",4)
            assert_items(lab,p,"iron_helmet",1)
            assert_items(lab,p,"lantern",3)
            assert_items(lab,p,"oak_log",1)
            assert stored(lab,a[0])[:2]==(11,"RECEIVE")
            assert stored(lab,b[0])[0]==0
            print("PASS restart retained separate grants, pause, inventory and equipment, returned items exactly once",flush=True)
            empty_controls(lab,p,v,a[0])
            depart(lab,q,1);depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":run(*t.prepare(yard.base.options()))
