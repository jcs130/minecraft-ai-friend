"""Port only the standing guild notices from this repository. No world or character state."""
import re
import json
import sys
from catalog import LEGACY, ROOT, encode

OUT=ROOT/"guild/src/main/resources/duties.json"
ROW=re.compile(
    r'new Contract\("(\w+)", "([^"]+)", (?:"[^"]+"|PilgrimageRoute\.DESCRIPTION),\s*'
    r'Material\.(\w+),\s+Goal\.(\w+), (\d+), (\d+), (\d+), (\d+), (\d+), '
    r'Material\.(\w+), (\d+)(?:, (?:"(\w+)"|null)(?:, (\d+))?)?\)')
# Keep the route and floor in local terminology. Strings from the legacy UI can contain old commands.
LABELS={
    "biome_border":"徒步走过一道群系分界",
    "high_peak":"在开阔的自然山脊上远眺",
    "trial_seven":"自第六层抵达七层驿站",
    "witch_hunter":"试炼塔内击败三名女巫",
    "pair_teach":"与一位青铜或黑铁学员共同通关任一战斗层",
    "pilgrimage":"跨群系远行或长途步行，再回起点",
    "fasting":"接单起不进食，通过第三层",
    "flawless":"接单起不倒下，通过第三层",
    "light_pack":"轻装通过第二层，背包占用至多十格",
    "stone_only":"带朴素装备通过第二层",
    "treasure_keeper":"将三份试炼物资领进背包",
    "lantern_light":"亲手点亮十处火把或灯笼",
    "lost_town":"走进自然生成的古镇废墟",
    "desert_explorer":"踏查天然的沙漠遗迹",
    "stone_riddle":"找到亡者仍在做买卖的地方",
    "lantern_riddle":"解开谜面，把谜底交给公会",
    "erudite":"累积办过三类公会委托",
    "oracle_road":"在西街问路，步行远行二百格",
}
GOODS={"POPPY":"虞美人","HONEY_BOTTLE":"蜂蜜瓶","SWEET_BERRIES":"甜浆果","DIAMOND":"钻石","LANTERN":"灯笼"}

def duties():
    raw=(LEGACY/"GuildManager.java").read_text("utf-8")
    raw=raw[raw.index("List<Contract> CONTRACTS ="):raw.index("static int contractCount")]
    retired=set(re.findall(r'"([a-z_]+)"',(LEGACY/"RetiredActivities.java").read_text("utf-8")))
    records=ROW.findall(raw)
    assert len(records)==raw.count("new Contract(")==37
    assert {r[0] for r in records} & retired=={"harvest_home"}
    out=[]
    for key,title,icon,kind,n,floor,rank,fame,coins,bonus,count,site,dim in records:
        if key in retired:
            continue
        # The two shorter legacy constructors default to dim 0 (with site) or dim 1 (no site).
        group=int(dim) if dim else (0 if site else 1)
        step=dict(goal=kind.lower(),target=int(n))
        label=LABELS.get(key)
        if kind=="EXPLORE":
            if site in ("desert_ruins","ruin_town"):
                step.update(goal="structure",dimension="overworld",structures=["nova_structures:"+site],
                            min_distance=1,min_sections=1,min_seconds=1)
            else:
                step.update(site=site)
                label="亲自抵达"+dict(undead_crypt="亡灵墓穴",creeping_crypt="蔓生墓穴",bunker="地下堡垒",
                                 illager_camp="黑旗林营")[site]+"集结点"
        if kind=="DONATE":
            step.update(item=site)
            label=label or ("交付"+GOODS[site]+" ×"+n)
        if int(floor):
            label=label or ("同队合力完成" if kind=="PARTY_FLOOR" else "参加并通过")+"试炼第 "+floor+" 层"
            step.update(floor=int(floor))
        if kind=="KILLS":
            label="在试炼塔参与击败 "+n+" 名守卫"
        assert label,key
        step["label"]=label
        out.append(dict(id=key,title=title,icon=icon,discipline="",rank=int(rank),fame=int(fame),coins=int(coins),
                        bonus=bonus,count=int(count),skills=[],duty=True,dim=group,steps=[step]))
    assert len({r["id"] for r in out})==36
    assert {r["dim"] for r in out}==set(range(6))
    return out

if __name__=="__main__":
    rows=duties()
    if sys.argv[1:]==["--write"]:
        OUT.write_text(encode(rows),"utf-8",newline="\n")
    assert json.loads(OUT.read_text("utf-8"))==rows
    print("PASS guild 36 standing notices, six families, retired notice absent")
