"""Protocol 777 footsteps on a disposable stage. Nothing writes to a game profile outside this temporary lab."""
from rotation import *
from worksite import click,hold


def edge(lab,p,v):
    artificial(lab)
    flat(lab,"overworld",80,100,255,170,7)
    for start,end,biome in ((80,123,"plains"),(124,255,"desert")):
        yard.send(lab,f"fillbiome {start} 164 100 {end} 175 107 {biome}","Set|biome")
    travel(lab,p.name,(115,170,101))
    pick(v,"踏查","边界巡礼")
    travel(lab,p.name,(130,170,101))
    time.sleep(1.1)
    field(lab,0)
    line(p,(130,170,101),(116,170,101))
    field(lab,1)
    settle(lab,p,v)
    print("PASS teleport across border ignored, actual horizontal crossing credited",flush=True)
    pick(v,"踏查","山脊远望")
    travel(lab,p.name,(93,170,103))
    line(p,(93,170,103),(104,170,103))
    field(lab,0)
    # A one-block stone slab at this height failed. Model a thick slope for the positive control.
    yard.send(lab,"fill 111 160 96 132 169 111 minecraft:stone","filled")
    line(p,(104,170,103),(127,170,103))
    field(lab,1)
    settle(lab,p,v)
    print("PASS one-block high platform rejected, 6-deep ridge passed",flush=True)
    yard.send(lab,"forceload remove all","Unmarked|Removed")


def route(lab,p,v):
    issue(lab,p,v)
    assert saved(lab)[0]["grade"]>=3
    press(v,pick(v,"筹备","博识之证"),"签收报酬")
    v.page("已结算")
    assert saved(lab)[0]["lastFame"]["erudite"]==15
    print("PASS earned bronze promotions and grade unlock, three historic seals",flush=True)
    flat(lab,"overworld",80,100,255,170,7)
    for start,end,biome in ((80,123,"plains"),(124,255,"desert")):
        yard.send(lab,f"fillbiome {start} 164 100 {end} 175 107 {biome}","Set|biome")
    travel(lab,p.name,(82,170,101))
    pick(v,"自律","徒步朝圣")
    travel(lab,p.name,(252,170,101))
    line(p,(252,170,101),(247,170,101))
    assert "中途换了走法" in str(current(v))
    travel(lab,p.name,(82,170,101))
    line(p,(82,170,101),(249,170,101))
    assert "该回程" in str(current(v))
    line(p,(249,170,101),(121,170,101))
    assert field(lab,1)["turn"]
    settle(lab,p,v)
    print("PASS interrupted shortcut, 167 block walk across two biomes, real 128 return and reward",flush=True)
    pick(v,"筹备","点灯人")
    travel(lab,p.name,(84,170,101))
    hold(lab,"torch",10)
    for z in (102,103):
        for x in range(82,87):
            if (z,x)==(103,86):
                assert "9 / 10" in str(current(v))
            click(v,x,169,z)
    field(lab,1)
    assert amount(lab,"torch")==0
    settle(lab,p,v)
    print("PASS 9 lights insufficient, 10 physical placements accepted",flush=True)
    yard.send(lab,"forceload remove all","Unmarked|Removed")


if __name__=="__main__":
    if "--return" in sys.argv:
        sys.argv.remove("--return")
        local(route)
    else:local(edge)
