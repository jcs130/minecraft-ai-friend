"""Static contract coverage, links, reachability and privacy. Separate from server event checks."""
from collections import Counter
import json
from pathlib import Path

RES=Path(__file__).resolve().parents[1]/"src/main/resources"


def records(file):
    return [row.split("|") for row in (RES/file).read_text("utf8").splitlines() if row and row[0]!="#"]


def check():
    db=json.loads((RES/"charter.json").read_text("utf8"))
    jobs={item["id"]:item for item in db["quests"]}
    lines=records("patrons.tsv")
    people={row[0] for row in records("trades.tsv")}
    goals=Counter(s["goal"] for j in jobs.values() for s in j["steps"])
    links={j:(a,v,n) for j,a,v,n,_,_ in lines}
    assert len(jobs)==len(links)==len(people)==len(lines)==40 and jobs.keys()==links.keys()
    assert {a for a,_,_ in links.values()}==people and sum(goals.values())==66 and len(goals)==23
    assert len(db["works"])==7 and len(db["grades"])==18
    assert sum(j["once"] for j in jobs.values())==26
    assert sum(j["project"] for j in jobs.values())==7
    assert sum(1 for j in jobs.values() if j["discipline"])==5
    for i in (4,5):
        assert len({a[i] for a in lines})==40
        assert all(len(a[i])>=12 and "/" not in a[i] for a in lines)
    assert {v for _,v,_ in links.values()}=={"bridge","watch","lantern","convoy","relief","archive","survey"}
    sites={i["id"]:i for i in json.loads((RES/"expeditions.json").read_text("utf8"))["sites"]}
    for j,(a,v,n) in links.items():
        assert j!=n and n in jobs and a!=links[n][0]
        row=jobs[j]
        for step in row["steps"]:
            if step["goal"] in ("explore","site_clear"):
                assert step["site"] in sites and step["site"]!="trial"
            if step["goal"] in ("floor","party_floor"):
                assert 1<=step["floor"]<=15 and step["floor"]!=7
            if row["project"]:
                diagram=db["works"][step["site"]]
                assert set(diagram)=={"size","deck","parts","palette","outputs","start","finish"}
                w,h,d=diagram["size"]
                assert all(1<=n<=32 for n in (w,h,d))
                assert 0<=diagram["deck"]<h
                for obj in diagram["outputs"]:
                    assert obj["kind"] in diagram["parts"]
                    assert all(0<=x<n for x,n in zip(obj["offset"],diagram["size"],strict=True))
                if step["goal"]=="road":
                    assert w*d==21 and step["target"]==80
                if step["goal"]=="bridge":
                    assert w*d>=step["target"]>=d and diagram["start"][2]==0 and diagram["finish"][2]==d-1
    daily=json.loads((RES/"duties.json").read_text("utf8"))
    actors=records("rotations.tsv")
    assert len(daily)==len(actors)==36 and len({r["id"] for r in daily})==36
    assert {r["id"] for r in daily}=={a[0] for a in actors} and not jobs.keys()&{a[0] for a in actors}
    assert not any(a[0]=="harvest_home" for a in actors)
    assert {r["dim"] for r in daily}==set(range(6)) and all(r["duty"] for r in daily)
    assert all(r["steps"][0]["target"]>=1 and 0<=r["rank"]<6 for r in daily)
    assert all(a in people and k!=n and n in jobs.keys()|{x[0] for x in actors}
               and v in {x[2] for x in lines} for k,a,v,n,_,_ in actors)
    assert len({row[4] for row in lines+actors})==len({row[5] for row in lines+actors})==76
    all_links=links|{j:(a,v,n) for j,a,v,n,_,_ in actors}
    assert sum(all_links[n][0]!=a for k,a,v,n,_,_ in actors)>=24
    for row in daily:
        step=row["steps"][0]
        if step["goal"]=="explore":assert step["site"] in sites and step["site"]!="trial"
        if step["goal"]=="structure":assert step["structures"] in (["nova_structures:desert_ruins"],["nova_structures:ruin_town"])
        if step["goal"]=="claims":assert step["target"]==3
    for key in ("mobs","elite"):
        rooms=sites["trial"]["rooms"]
        floors=[i+1 for i,r in enumerate(rooms) if any(e["kind"]=="WITCH" for e in r[key] or r["mobs"])]
        assert floors[:3]==([6,9,12] if key=="mobs" else [5,9,12])
    print("PASS 36 standing notices, six families, 76 follow-ups, witch hints for both encounter tables",flush=True)
    print("PASS old charter",len(jobs),"jobs, 40 distinct patrons and continuations, 66 goals, 7 relative plans",flush=True)


if __name__=="__main__":check()
