"""Select only static public grade and contract data. No old accounts, player claims or live orders."""
import argparse
from pathlib import Path
from catalog import read,encode,ROOT
DEST=ROOT/"guild/src/main/resources/charter.json"


def charter(folder):
    ranks=read(folder/"adventurer-grades.yml")["grades"]
    old=read(folder/"task-market.yml")["tasks"]
    result=dict(grades=[],quests=[])
    for grade in ranks:
        result["grades"].append(dict(fame=grade["fame"],groups=grade["requires-any"],fresh=grade["fresh-any"]))
    for key,v in old.items():
        r=v["reward"]
        desc=dict(id=key,title=v["title"],icon=v["icon"],discipline=v.get("profession",""),
                  fame=r["fame"],coins=r["emeralds"],bonus=r["bonus"],count=r["bonus-count"],
                  once=v.get("repeat")=="once",steps=[])
        for step in v["steps"]:
            s=dict(label=step["title"],goal=step["goal"],target=step["target"])
            for k in ("dimension","site","biome","item","floor","zone-size","min-seconds","min-distance",
                      "min-sections","min-height-span","min-biomes","treasure-radius","return-radius"):
                if k in step:s[k.replace("-","_")]=step[k]
            s["structures"]=[step["structure"]] if step.get("structure") else step.get("structures",[])
            desc["steps"].append(s)
        result["quests"].append(desc)
    if len(ranks)!=18 or len(old)!=40 or sum(len(a["steps"]) for a in result["quests"])!=66:
        raise ValueError("Review changed charter before importing.")
    return encode(result)


if __name__=="__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("--snapshot",type=Path,required=True)
    ap.add_argument("--refresh",action="store_true")
    a=ap.parse_args()
    text=charter(a.snapshot/"plugins/AgentFriend")
    if a.refresh:DEST.write_text(text,"utf8",newline="\n")
    if text!=DEST.read_text("utf8"):raise ValueError("Guild charter drift")
    print("PASS 18 grades, 40 jobs, 66 objectives")
