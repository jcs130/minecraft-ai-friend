"""Select public, authored gameplay values from the server owner's AgentFriend content."""
from pathlib import Path
from collections import Counter
import re
import json
import yaml

ROOT=Path(__file__).resolve().parents[2]
LEGACY=ROOT.parent/"plugins/AgentFriend/src/org/afuhome/agentfriend"
MUSTER={"undead_crypt":[-691,68,-425],
    "creeping_crypt":[-767,68,539],
    "bunker":[419,80,-695],
    "illager_camp":[-801,72,-773],
    "aincrad_01":[770,65,105],
    "corsair_cove":[676,67,-387],
    "deep_mineworks":[728,79,-741],
    "ember_foundry":[-756,107,-195],
    "frost_keep":[575,66,957],
    "jungle_covenant":[-783,69,342],
    "sky_watch":[127,71,872],
    "sunken_dynasty":[63,64,694],
    "tide_sanctum":[-574,65,419],
    "void_citadel":[-937,65,659],
    "winter_manor":[677,67,451]}
TOWER=[-42,91,-71]
GUILD=[-40,75,-12]
Y=[68,56,44,32,20,8,-4,-16,-28,-40,-40,-28,-16,-4,8]
RADII=[12,12,12,12,12,12,16,18,18,20,22,22,22,22,24]
CENTERS=[-590]*6+[-510]*4+[-350]*5
DX,DZ=548,243
# Areas with no historical approach get their own new gate, south of the event.
EXTRA={"illager_camp":(0,32),"sunken_dynasty":(0,27)}
TIPS=[
"苔衣步卒守在洞口。相互照看，先认清西北角的出口。",
"沙岩柱能挡住视线。走出柱影时留意伏在墙角的蜘蛛。",
"冰面不容易停住脚。看清掩体，留出转身的位置。",
"注意火焰，靠石柱避开火球，别等着自动获得抗火。",
"海晶柱后有窄道，留意水边的溺尸。",
"深层宝库是前六层的最后一关，下一层有补给。",
"灯火驿站可以休整、买补给、回收和领取个人奖励。准备好再出发。",
"留意幽暗的矿道和高台上方，别和同伴失散。",
"跟着星纹绕过石柱，先清内圈。",
"深渊守卫会发起冲撞，注意预兆，给它留出通路。",
"断桥两侧有高低差，回到桥墩边重新集结。",
"书架间有浅水，绕到干地可以快些移动。",
"避开熔池，沿赤铜边缘通行。这里不会自动获得抗火。",
"压力板会点亮附近的灯，脚下热砖会灼伤。",
"星灯主宰守在最后一庭。留意冲撞方向，登顶后到个人箱看首次奖励。"]
SITES=tuple(MUSTER)


def read(path):
    return yaml.safe_load(path.read_text("utf-8-sig"))


def add(a,b):
    return [i+j for i,j in zip(a,b,strict=True)]


def delta(key,source):
    return [a-b for a,b in zip(MUSTER[key],source.get("approach",source)["entry"],strict=True)]


def gate(key):
    x,y,z=MUSTER[key]
    u,v=EXTRA.get(key,(0,0))
    return [x+u,y,z+v]


def monster(m):
    return dict(kind=m["type"],count=int(m.get("count",1)),hp=int(m.get("health",0)),name=m.get("name",""))


def trial(af):
    waves=read(af/"trial-waves.yml")["floors"]
    source=(LEGACY/"DungeonManager.java").read_text("utf8").split("List<Theme> THEMES = List.of(")[1]
    bodies=source.split("private final AgentFriendPlugin")[0].split('new Theme("')[1:]
    assert len(bodies)==15 and len(waves)==6
    rooms=[]
    for n,desc in enumerate(bodies,1):
        title=desc.split('"',1)[0]
        mobs=re.findall(r'EntityType\.(\w+)',desc)
        loot=[[a,int(b)] for a,b in re.findall(r'new Loot\(Material\.(\w+), (\d+)\)',desc)]
        enemies=[]
        for t in mobs:
            hp=150 if n==15 else 90
            name="星灯主宰" if n==15 else "深渊守卫"
            enemies.append(dict(kind=t,count=1,hp=hp if t=="RAVAGER" else 0,name=name if t=="RAVAGER" else ""))
        hard=[monster(m) for m in waves.get(str(n),[])]
        r=RADII[n-1]
        x,y,z=CENTERS[n-1]+DX,Y[n-1]+1,-305+DZ
        spots=([(0,12),(-13,-11),(13,-11),(-13,11),(13,11),(0,-14)] if n in (10,15)
               else [(-12,-10),(12,-10),(-12,10),(12,10),(0,13),(0,-13),(-14,0),(14,0),(-9,13),(9,13),(-9,-13),(9,-13)] if n>=8
               else [(-6,-5),(6,-5),(-6,5),(6,5),(0,7),(0,-7),(-8,0),(8,0),(-10,-8),(10,-8),(-10,8),(10,8)])
        rooms.append(dict(name=title,tip=TIPS[n-1],center=[x,y,z],radius=r,
            spawns=[[x+a,y,z+b] for a,b in spots],mobs=enemies,elite=hard,
            loot=[dict(kind=a,count=b) for a,b in loot]))
    assert len(rooms)==15 and not rooms[6]["mobs"] and rooms[14]["mobs"][0]["hp"]==150
    return dict(id="trial",name="试炼塔",gate=TOWER,button=[-48,92,-70],icon="BEACON",rooms=rooms,coins=0)


def build(af):
    old=read(af/"dungeons.yml")["sites"]
    assert set(old)==set(MUSTER)
    entries=[trial(af)]
    relics=(LEGACY/"DungeonRelics.java").read_text("utf8")
    catalog={k:(n,t) for k,n,t in re.findall(r'new Relic\("(\w+)","([^"]+)",Material\.(\w+),',relics)}
    for key in SITES:
        v=old[key]
        offset=delta(key,v)
        rooms=[]
        for j,room in enumerate(v["rooms"]):
            center=add(room["center"],offset)
            pts=[add(p,offset) for p in room.get("spawn-points",[])]
            if not pts:
                assert key=="illager_camp"
                pts=[add(center,[a,0,b]) for a,b in ((4,-4),(-4,4),(-5,0),(5,2),(0,5))]
            award=v["reward"]
            coins=award["emeralds"]
            bonus=dict(kind=award["item"],count=award["count"])
            rooms.append(dict(name=room["name"],tip=room.get("hint",""),center=center,radius=room["radius"],
                              spawns=pts,mobs=[monster(m) for m in room["mobs"]],elite=[],
                              loot=[bonus] if j==len(v["rooms"])-1 else []))
        where=gate(key)
        appearance=catalog[key]
        entries.append(dict(id=key,name=v["name"],gate=where,button=add(where,[0,0,2]),icon=v["icon"],
                            rooms=rooms,coins=coins,relic=appearance[0],material=appearance[1]))
    # Preserve the old locations except for six candidates obstructed by the actual
    # furniture, portcullis and broken floor. Move the candidates, never the scenery.
    safe={(38,-3,-55):[38,-3,-56],(198,9,-50):[198,9,-54],(-797,72,-777):[-797,72,-776],
          (-806,72,-773):[-806,72,-772],(-787,72,-773):[-790,72,-772],(-937,67,653):[-937,67,651]}
    for s in entries:
        for r in s["rooms"]:
            r["spawns"]=[safe.get(tuple(p),p) for p in r["spawns"]]
    assert sum(len(s["rooms"]) for s in entries)==58
    board=read(af/"dynamic-board.yml")
    templates=[]
    for k,m in board["templates"].items():
        if m.get("item") and m.get("source")=="shared_stock":
            templates.append(dict(id=k,title=m["title"],kind=m["item"],threshold=m["trigger-below"],
                                  count=m["max-request"],fame=m["reward"]["fame"],coins=m["reward"]["emeralds"]))
    assert templates
    return dict(sites=entries,grades=[l["fame"] for l in read(af/"adventurer-grades.yml")["grades"]],
                board=templates)


def encode(data):
    return json.dumps(data,ensure_ascii=False,indent=1,separators=(",",":"))+"\n"
