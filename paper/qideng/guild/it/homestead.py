"""Home ownership and tutorial from ordinary 777 players. Only an isolated lab."""
import sqlite3, time, uuid, hashlib, struct
from keepsake_it import fixture, loaded, t, yard
from market import press, depart
from tide import pick

def follow_world(p):
    receive=p._receive
    chunks=set()
    loading=False
    pose=None
    def wrap(ident,buf):
        nonlocal loading,pose
        if p.phase!="play":return receive(ident,buf)
        if ident==0x54:
            chunks.clear()
            loading=True
            pose=None
        if loading and ident==0x2e:
            chunks.add(struct.unpack_from(">ii",buf.getvalue(),buf.tell()))
        receive(ident,buf)
        if loading and ident==0x49:pose=p.pose
        if loading and pose and (int(pose[0]//16),int(pose[2]//16)) in chunks:
            p._send(0x2c)
            loading=False
    p._receive=wrap

def ledger(lab):
    path=lab.home/"plugins/QidengCommons/homesteads.sqlite"
    assert path.is_file()
    with sqlite3.connect(path.as_uri()+"?mode=ro",uri=True) as db:
        return {o:(s,m,q) for o,s,m,q in db.execute("SELECT owner,slot,marks,quiet FROM deeds")}

def row(lab,p):
    key=str(uuid.UUID(bytes=hashlib.md5(("OfflinePlayer:"+p.name).encode()).digest(),version=3))
    return ledger(lab).get(key,(None,0,0))

def ask(v,cmd,title):
    time.sleep(.44)
    v.peer.command(cmd)
    return v.page(title)

def preview(v,style):
    page=ask(v,"家园","初到樱渡里")
    assert "七步入门" in str(page)
    return pick(v,page,style,"入住")

def pos(x,y,z):
    return ((x&0x3ffffff)<<38)|((z&0x3ffffff)<<12)|(y&0xfff)

def touch(v,x,y,z,face=1):
    v.peer._guard()
    v.sequence+=1
    hit=struct.pack(">QBfff??",pos(x,y,z),face,.5,1. if face==1 else .5,1. if face==3 else .5,False,False)
    v.peer._send(0x42,bytes(1)+hit+t._varint(v.sequence))
    time.sleep(.48)

def select(p,slot):
    p._guard()
    p._send(0x36,struct.pack(">h",slot))
    time.sleep(.22)

def dig(v,x,y,z):
    v.peer._guard()
    v.sequence+=1
    v.peer._send(0x29,bytes(1)+struct.pack(">QB",pos(x,y,z),1)+t._varint(v.sequence))
    time.sleep(.32)

def barrel(v,x,z,denied=False):
    v.window.menu=None
    touch(v,x-2,65,z+20,3)
    if denied:
        assert v.window.menu is None
        return
    end=time.monotonic()+4
    while v.window.menu is None and time.monotonic()<end:time.sleep(.1)
    assert v.window.menu is not None,"barrel unavailable"

def close(v):
    v.peer._send(0x13,t._varint(v.window.menu))
    v.window.menu=None
    time.sleep(.35)

def take(v,source,hotbar):
    # Number-key swap in this player's already open barrel.
    w=v.window
    packet=t._varint(w.menu)+t._varint(w.state)+struct.pack(">hBBBB",source,hotbar,2,0,0)
    v.peer._send(0x12,packet)
    time.sleep(.42)

def move(p,x,z,n=6):
    p._guard()
    p._send(0x0d)
    for i in range(1,n+1):
        p._send(0x1f,struct.pack(">dddffB",x+.5,65.,z+.5-.2*i,180.,30.,1))
        p._send(0x0d)
        time.sleep(.065)
    time.sleep(.35)

def isblock(lab,at,material):
    yard.send(lab,"execute in qideng:homestead if block "+at+" minecraft:"+material,"Test passed")

def assert_items(lab,p,kind,count):
    word="Found "+str(count)+" " if count else "No items"
    yard.send(lab,"clear "+p.name+" minecraft:"+kind+" 0",word)

def expect(lab,p,bits,seconds=7):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        current=row(lab,p)
        if current[1]&bits==bits:return current
        time.sleep(.18)
    raise AssertionError((bits,row(lab,p)))

def arrived(p):
    import re
    msg=re.compile("驿站抵达|未出发|已取消|落点暂不可用|路段没有加载完成|行程未能抵达|当前无法使用驿站")
    def check(s):
        hit=msg.search(s)
        if hit and hit.group()!="驿站抵达":raise AssertionError((p.name,hit.group()))
        return bool(hit)
    class Probe:
        search=staticmethod(check)
    p.wait(Probe(),35)

def setup(lab,p,v,q,w):
    follow_world(p);follow_world(q)
    p.wait("开始安家")
    p.command("sethome riverside")
    p.wait("成功设置家")
    p.command("回家")
    v.page("初到樱渡里")
    assert row(lab,p)[0] is None
    model=preview(v,"竹影小院")
    press(v,model,"实地看房")
    arrived(p)
    time.sleep(1.5)
    assert row(lab,p)[0] is None
    # Slot nine, east of the previous show home. Nothing here can be claimed.
    barrel(v,136,-56,True)
    p.wait("只供看房")
    touch(v,138,67,-36,3)
    panel=v.page("初到樱渡里")
    assert "回云津里" in str(panel)
    assert row(lab,p)[0] is None
    yard.send(lab,"execute in qideng:homestead run tp QdCity 136.5 65 -49.5 180 0","Teleported QdCity")
    time.sleep(.75)
    touch(v,136,65,-52,3)
    isblock(lab,"136 65 -52","spruce_door[open=true]")
    touch(v,136,65,-52,3)
    isblock(lab,"136 65 -52","spruce_door[open=false]")
    print("PASS toured unassignable model, door opens, refused supplies, sign opens own page",flush=True)
    a=preview(v,"樱瓦小筑")
    b=preview(w,"樱瓦小筑")
    assert row(lab,p)[0] is None and row(lab,q)[0] is None
    press(v,a,"确认入住并前往")
    press(w,b,"确认入住并前往")
    p.wait("地契已收好")
    q.wait("地契已收好")
    arrived(p)
    arrived(q)
    time.sleep(.8)
    assert row(lab,p)==(0,129,0) and row(lab,q)==(4,129,0)
    press(v,a,"确认入住并前往")
    assert len(ledger(lab))==2
    page=ask(v,"house","家园")
    deed=pick(v,page,"查看地契","地契")
    assert "樱渡里 1 号" in str(deed) and "X -12 至 27" in str(deed)
    print("PASS two pending previews, same plan, two disjoint titles, duplicate callback and negative coordinates",flush=True)
    barrel(v,8,8)
    expect(lab,p,2|256)
    take(v,0,0);take(v,1,1)
    close(v)
    assert_items(lab,p,"torch",8)
    assert_items(lab,p,"wheat_seeds",8)
    barrel(v,8,8)
    close(v)
    yard.send(lab,"execute in qideng:homestead unless items block 6 65 28 container.* minecraft:torch","Test passed")
    print("PASS real barrel, 8 + 8 taken, no refill",flush=True)
    select(p,0)
    touch(v,10,67,28,3)
    assert "樱渡里 1 号" in str(v.page("家园"))
    touch(v,9,64,30)
    p.wait("巷道")
    isblock(lab,"9 65 30","air")
    assert_items(lab,p,"torch",8)
    move(p,8,31,11)
    select(p,1)
    touch(v,6,64,26)
    isblock(lab,"6 65 26","wheat")
    expect(lab,p,8)
    assert row(lab,p)[1]&4==0
    select(p,0)
    touch(v,8,64,26)
    isblock(lab,"8 65 26","torch")
    expect(lab,p,4)
    assert_items(lab,p,"torch",7)
    print("PASS road rejects building; actual wheat before torch counts for the owner only",flush=True)

def edges(lab):
    assert lab.home.name.startswith("qd-")
    prefix="execute in qideng:homestead run "
    def block(pos,material):
        yard.send(lab,prefix+"setblock "+pos+" "+material,"Changed|Set block|changed")
    for piston in (19,26):
        block(f"{piston} 66 4","piston[facing=east]")
        block(f"{piston+1} 66 4","oak_planks")
        block(f"{piston-1} 66 4","redstone_block")
    yard.send(lab,prefix+"fill 22 65 25 24 67 27 stone","filled")
    block("23 66 27","water")
    block("6 65 27",'hopper[facing=south]{Items:[{Slot:0b,id:"minecraft:paper",count:1}]}')
    time.sleep(2)
    isblock(lab,"21 66 4","oak_planks")
    isblock(lab,"27 66 4","oak_planks")
    isblock(lab,"28 66 4","air")
    isblock(lab,"23 66 28","air")
    isblock(lab,"23 66 27","water")
    yard.send(lab,"execute in qideng:homestead if items block 6 65 27 container.* minecraft:paper","Test passed")
    yard.send(lab,"execute in qideng:homestead unless items block 6 65 28 container.* minecraft:paper","Test passed")
    print("PASS in-lot piston works, edge piston and water stop, no hopper transfer to private service",flush=True)

def protect(lab,p,v,q,w):
    # Visiting a neighbour via synthetic fixture movement grants no access.
    yard.send(lab,"execute in qideng:homestead run tp QdOther 8.5 65 30.5 180 0","Teleported QdOther")
    time.sleep(1)
    barrel(w,8,8,True)
    q.wait("保管物品")
    move(q,8,30)
    dig(w,8,65,26)
    isblock(lab,"8 65 26","torch")
    yard.send(lab,"give QdOther minecraft:torch 1","Gave")
    select(q,0)
    touch(w,9,64,26)
    isblock(lab,"9 65 26","air")
    assert_items(lab,q,"torch",1)
    assert row(lab,q)==(4,129,0)
    print("PASS visitor may walk but cannot open, mine or build; no stolen proof",flush=True)
    # Plain text is still delivered to a nearby listener. It must not open a menu or travel.
    for phrase in ("回家","回城","家园","安家"):
        p.say(phrase)
        q.wait(phrase)
        time.sleep(.65)
    time.sleep(3.3)
    assert v.pages.empty() and not row(lab,p)[1]&16
    yard.send(lab,"execute as QdCity at @s if dimension qideng:homestead","Test passed")
    q.command("回家")
    q.wait("驿站出发")
    move(q,8,29,4)
    q.wait("驿站行程已取消")
    edges(lab)
    p.command("回城")
    p.wait("驿站出发")
    p.command("家园 取消")
    p.wait("驿站行程已取消")
    time.sleep(3.5)
    assert not row(lab,p)[1]&16
    print("PASS local phrases still heard as chat, no travel or popups, cancelled /回城",flush=True)
    p.command("回城")
    p.wait("驿站抵达",20)
    expect(lab,p,16)
    t._move(lab,"4.5 71 8.5 facing entity @e[tag=qd_resident_r01,limit=1] eyes")
    time.sleep(1.6)
    p.say("木槿你好")
    expect(lab,p,32,15)
    page=ask(v,"house","翻开委托")
    pick(v,page,"翻开委托","公会委托")
    assert expect(lab,p,64)[1]==511
    print("PASS actual return, named resident reply and real guild board; all 7 steps",flush=True)
    page=ask(w,"家园","家园")
    press(w,page,"暂停引导")
    w.page("已暂停")
    assert row(lab,q)[2]==1
    p.command("回家 riverside")
    p.wait("已存的传送点")
    p.command("回家")
    arrived(p)
    time.sleep(1)
    yard.send(lab,"execute as QdCity at @s if dimension qideng:homestead","Test passed")
    p.command("home riverside")
    p.wait("传送完成",20)
    time.sleep(1)
    yard.send(lab,"execute as QdCity at @s if dimension minecraft:overworld","Test passed")
    assert row(lab,p)==(0,511,0)
    p.command("house go")
    p.wait("驿站出发")
    p.command("house cancel")
    p.wait("驿站行程已取消")
    p.command("回家")
    arrived(p)
    time.sleep(1)
    print("PASS /sethome and named /home across worlds, /回家 without a deed, arguments and both cancellations",flush=True)
    depart(lab,q,1)
    depart(lab,p,0)

def check_again(lab):
    p,v=t.enter(lab,again=True)
    follow_world(p)
    state=row(lab,p)
    assert state==(0,511,0)
    page=ask(v,"house","樱渡里 1 号")
    assert "复习七步" in str(page)
    p.command("house go")
    time.sleep(5.5)
    isblock(lab,"8 65 26","torch")
    barrel(v,8,8)
    close(v)
    yard.send(lab,"execute in qideng:homestead unless items block 6 65 28 container.* minecraft:torch","Test passed")
    assert_items(lab,p,"torch",7)
    depart(lab,p,0)
    q,w=t.enter(lab,name="QdOther",again=True)
    assert row(lab,q)==(4,129,1)
    page=ask(w,"家园","已暂停")
    press(w,page,"继续引导")
    w.page("打开门廊木桶")
    assert row(lab,q)==(4,129,0)
    depart(lab,q,0)
    print("PASS cold reload, locker and torch preserved, same UUID titles, independent pause and resume",flush=True)

def verify_agents(lab):
    assert sorted(ledger(lab).values())==[(1,511,0),(3,129,1)],sorted(ledger(lab).values())
    print("PASS independent agent titles, owner completed, neighbour paused",flush=True)

def main():
    import sys
    via="--via" in sys.argv
    if via:sys.argv.remove("--via")
    lab,_=fixture(yard.base.options())
    if via:
        import mine
        mine.via(lab)
        try:
            with lab.run():
                loaded(lab)
                mine.run(lab,"26.1","garden")
            t.clean(lab)
        finally:yard.base.assert_clean(lab)
        return
    try:
        with lab.run():
            loaded(lab)
            yard.send(lab,"commonscheck","HOME ready=true plots=0")
            p,v=t.enter(lab)
            q,w=t.enter(lab,"QdOther",2)
            setup(lab,p,v,q,w)
            protect(lab,p,v,q,w)
        with lab.run():
            loaded(lab)
            yard.send(lab,"commonscheck","HOME ready=true plots=2")
            check_again(lab)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
