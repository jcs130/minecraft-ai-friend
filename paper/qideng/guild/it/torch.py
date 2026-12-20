"""Count actual crafting operations instead of equating a four-torch output with four crafts."""
from worksite import *
from village import _varint


def grid(v,raw,mode=0):
    v.peer._guard()
    ident=_varint(0)+_varint(getattr(v.window,"state",0))
    v.peer._send(0x12,ident+struct.pack(">hBBBB",raw,0,mode,0,0))
    time.sleep(.34)


def scene(lab,p,v):
    artificial(lab)
    travel(lab,p.name,(-44,75,-14))
    sign(v,"饭桌与灯火","为夜归的人点灯")
    v.window.menu=0
    for i in range(2):
        yard.send(lab,"item replace entity QdCity hotbar.0 with coal","Replaced|Set|replaced")
        yard.send(lab,"item replace entity QdCity hotbar.1 with stick","Replaced|Set|replaced")
        time.sleep(.4)
        for slot in (36,1,37,3):grid(v,slot)
        grid(v,0,1)
        time.sleep(.4)
        assert amount(lab,"torch")==4*(i+1)
        if i==0:assert field(lab,0)["points"]==1
    field(lab,1)
    print("PASS two occupied grid crafts credited twice for eight torches",flush=True)
    # Restage the same eight plain torches in the selected slot for deterministic placement.
    yard.send(lab,"clear QdCity minecraft:torch 8","Removed")
    hold(lab,"torch",8)
    travel(lab,p.name,(84,172,101))
    yard.send(lab,"fill 80 169 96 87 169 107 minecraft:stone","Successfully filled|filled")
    travel(lab,p.name,(82,170,100))
    for x in range(80,83):click(v,x,169,102)
    assert amount(lab,"torch")==5
    field(lab,1)
    yard.send(lab,"setblock 81 170 102 air","Changed|Set|Successfully")
    click(v,83,169,102)
    assert amount(lab,"torch")==4
    field(lab,1)
    click(v,84,169,102)
    field(lab,2)
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"签收报酬")
    v.page("回信")
    assert saved(lab)[0]["pocket"]=={"BREAD":3,"EMERALD":4}
    print("PASS removed light excluded, four actually present, paid once",flush=True)


if __name__=="__main__":local(scene)
