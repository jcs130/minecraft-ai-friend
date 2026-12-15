"""The synthetic site is empty. Only 777 block placements can pass the builder audit."""
from dispatch import *
from village import _varint


def click(v,x,y,z,face=1):
    v.peer._guard()
    v.sequence+=1
    pos=((x&0x3ffffff)<<38)|((z&0x3ffffff)<<12)|(y&0xfff)
    v.peer._send(0x42,b"\0"+struct.pack(">QBfff??",pos,face,.5,1.,.5,False,False)+_varint(v.sequence))
    time.sleep(.24)


def hold(lab,kind,n=1):
    yard.send(lab,"item replace entity QdCity weapon.mainhand with minecraft:"+kind+" "+str(n),"Replaced|Set|replaced")
    time.sleep(.25)


def start(lab,p,v):
    artificial(lab)
    travel(lab,p.name,(-44,75,-14))
    panel=sign(v,"修路与营建","村北泥路")
    press(v,panel,"在脚下登记")
    p.wait("这里有建筑保护范围")
    assert not field(lab,0)["anchored"]
    travel(lab,p.name,(82,172,99))
    yard.send(lab,"fill 80 169 96 87 169 107 minecraft:stone","Successfully filled|filled")
    yard.send(lab,"fill 81 170 99 83 170 105 minecraft:cobblestone","Successfully filled|filled")
    travel(lab,p.name,(82,171,99))
    press(v,current(v),"在脚下登记")
    b=v.page("现场验收")
    press(v,b,"现场验收")
    p.wait("铺装 0 / 17")
    print("PASS hall construction refused, old pavement received zero credit",flush=True)
    yard.send(lab,"fill 81 170 99 83 170 105 air","Successfully filled|filled")
    hold(lab,"stone_bricks",19)
    travel(lab,p.name,(82,170,98))
    for z1,z2,start_z in ((99,102,98),(102,105,105)):
        travel(lab,p.name,(82,170,start_z))
        for z in range(z1,z2):
            for x in range(81,84):
                if z==104 and x>=82:continue
                click(v,x,169,z)
    time.sleep(.6)
    assert amount(lab,"stone_bricks")==3
    press(v,current(v),"现场验收")
    p.wait("铺装 16 / 17")
    print("PASS sixteen actual placements insufficient for eighty percent",flush=True)


def finish(lab,p,v):
    assert len(field(lab,0)["placed"])==16
    travel(lab,p.name,(82,170,105))
    click(v,82,169,104)
    time.sleep(.5)
    assert amount(lab,"stone_bricks")==2
    yard.send(lab,"setblock 82 172 104 stone","Changed|Set|Successfully")
    press(v,current(v),"现场验收")
    p.wait("铺装 16 / 17")
    yard.send(lab,"setblock 82 172 104 air","Changed|Set|Successfully")
    press(v,current(v),"现场验收")
    v.page("可复命")
    field(lab,1)
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"签收报酬")
    v.page("回信")
    u=saved(lab)[0]
    assert u["repeat"]["north_stone_road"]==1 and "shelter_basic" in u["certificates"]
    assert u["pocket"]=={"EMERALD":6,"TORCH":8} and town(lab)["built"]=={"north_stone_road":1}
    print("PASS restart, 17th real placement, headroom checked, one project receipt",flush=True)


if __name__=="__main__":local(start,finish)
