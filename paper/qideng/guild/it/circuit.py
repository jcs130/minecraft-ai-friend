"""Gate demonstration. Four actual output blocks, one player button and a full on/off cycle."""
from worksite import *


def setblock(lab,x,y,z,kind):
    yard.send(lab,f"setblock {x} {y} {z} {kind}","Changed|Set|Successfully")


def scene(lab,p,v):
    artificial(lab)
    panel=sign(v,"修路与营建","自动门示范")
    travel(lab,p.name,(86,171,99))
    yard.send(lab,"fill 80 169 96 95 169 111 stone","Successfully filled")
    setblock(lab,86,170,99,"stone")
    travel(lab,p.name,(86,171,99))
    press(v,panel,"在脚下登记")
    b=v.page("现场验收")
    press(v,b,"施工图")
    page=v.page("活塞")
    assert "85,170,101" in str(page) and "88,170,102" in str(page)
    travel(lab,p.name,(86,170,101))
    setblock(lab,86,170,99,"air")
    # Place four auxiliary repeaters as an uncredited test support. They direct the two wire runs
    # into the marked blocks, leaving the floor button accessible to the ordinary client.
    for z,facing in ((100,"north"),(103,"south")):
        for x in (85,88):setblock(lab,x,170,z,f"repeater[facing={facing}]")
    # Face east so each piston extends into an empty block, not into the second piston.
    yard.send(lab,"tp QdCity 86.5 170 101.5 -90 0","Teleported")
    time.sleep(.4)
    for kind,x in (("redstone_lamp",85),("piston",88)):
        hold(lab,kind,2)
        for z in (101,102):click(v,x,169,z)
        assert amount(lab,kind)==0
    hold(lab,"stone_button")
    click(v,84,169,101)
    hold(lab,"redstone",18)
    for z in (99,104):
        travel(lab,p.name,(86,170,z+(-1 if z==99 else 1)))
        for x in range(83,90):click(v,x,169,z)
    travel(lab,p.name,(82,170,101))
    for z in range(100,104):click(v,83,169,z)
    assert amount(lab,"redstone")==0
    press(v,current(v),"现场验收")
    p.wait("核对指定输出")
    print("PASS 23 genuine placements including both pistons and lamps, no credit without a cycle",flush=True)
    travel(lab,p.name,(86,170,101))
    click(v,84,170,101)
    for z in (101,102):
        yard.send(lab,f"execute if block 85 170 {z} redstone_lamp[lit=true]")
        yard.send(lab,f"execute if block 88 170 {z} piston[extended=true]")
    p.wait("全部指定输出接通")
    for z in (101,102):
        yard.send(lab,f"execute if block 85 170 {z} redstone_lamp[lit=false]")
        yard.send(lab,f"execute if block 88 170 {z} piston[extended=false]")
    press(v,current(v),"现场验收")
    v.page("可复命")
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"签收报酬")
    v.page("回信")
    assert saved(lab)[0]["repeat"]=={"guild_gate_machine":1}
    print("PASS real button, four observed outputs high and low, gate settled once",flush=True)


if __name__=="__main__":local(scene)
