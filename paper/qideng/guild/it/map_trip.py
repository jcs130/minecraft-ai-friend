"""A genuine generated buried chest on the fixture seed and a synthetic mission marker on a real map ID."""
from routes import *
from worksite import click,hold
from village import _varint


def chart(v):
    press(v,roster(v),"荒野手记")
    page=v.page("荒野手记")
    if "图上的远行" not in str(page["actions"]):
        press(v,page,"下一页")
        page=v.page("荒野手记")
    press(v,page,"图上的远行")
    return v.page("签下委托")


def hunt(lab,p,v):
    artificial(lab)
    travel(lab,p.name,(-44,75,-14))
    hold(lab,"map")
    p._send(0x43,_varint(0)+_varint(40)+struct.pack(">ff",0.,0.))
    time.sleep(.6)
    result=yard.send(lab,"data get entity QdCity SelectedItem","has the following")
    match=re.search(r'"minecraft:map_id":\s*(\d+)',result)
    assert match,result
    mid=match[1]
    press(v,chart(v),"签下委托")
    p.wait("标记")
    assert not saved(lab) or "field" not in saved(lab)[0]
    hold(lab,'filled_map[minecraft:map_id='+mid+',minecraft:map_decorations={target:{type:"minecraft:red_x",x:-343.0d,z:-839.0d,rotation:180.0f}}]')
    press(v,chart(v),"签下委托")
    v.page("签约地")
    assert field(lab,0)["mapId"]==int(mid)
    print("PASS unmarked map rejected, native map ID signed with fixture marker",flush=True)
    pos=[(-352,64,-837),(-335,64,-837),(-335,64,-835),(-352,64,-835)]
    travel(lab,p.name,pos[0])
    time.sleep(.95)
    for a,b in zip(pos,pos[1:]):line(p,a,b,velocity=1.8)
    page=current(v)
    assert "尚未开封" in str(page) and "可复命" not in str(page)
    yard.send(lab,"execute if block -343 60 -839 chest")
    # Remove sand, preserving the natural chest and its native loot table.
    yard.send(lab,"fill -343 61 -839 -343 63 -839 air","Successfully filled")
    travel(lab,p.name,(-342,64,-839))
    click(v,-343,60,-839)
    time.sleep(.45)
    if v.window.menu:p._send(0x13,_varint(v.window.menu))
    time.sleep(.6)
    page=current(v)
    assert "可以回程" in str(page),str(page["body"])
    travel(lab,p.name,(-44,75,-14))
    field(lab,1)
    press(v,current(v),"签收报酬")
    v.page("归帆的回信")
    u=saved(lab)[0]
    assert u["repeat"]=={"map_hunt":1} and u["destinations"]==["minecraft:buried_treasure/-343/-839"]
    print("PASS original chest opened, returned with map to signing point, one destination",flush=True)


if __name__=="__main__":local(hunt)
