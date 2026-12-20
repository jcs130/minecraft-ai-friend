"""Build the offline guide from in-repo UTF-8 metadata, game captures and actual Serial.assign samples."""
import base64
import hashlib
import json
from pathlib import Path
import re
import struct
import sys

BASE=Path(__file__).resolve().parent
ROOT=BASE.parent
RES=BASE/"src/main/resources"
SHOTS=ROOT/"reports/qd18"
JAVA=BASE/"src/main/java/city/qideng/guild"
VIEWS="gamewest gamedoor gamealia gameboard gamearch gamesteps gamekeeper gamelights hall bare north notes offers duty storyseal storyaccepted storyguide storyguild baker rate receipt parcel lamp towermoss towerice towerstop towerchime towersummit".split()
VIEWS += "cloudgate routekey eaststeps landing".split()
VIEWS += ["scroll"+str(n) for n in range(1,8)]+["room"+chr(97+n) for n in range(15)]


def read(p):
    return p.read_text("utf8")


def rows(f):
    return {k:data for line in read(RES/f).splitlines() if line and not line.startswith("#")
            for k,*data in [line.split("|")]}


BOOKS="nextpage thirdpage signed".split()
COAST="hand one us entry worldcard evening".split()
FRONT={"gamewest":"roses","gamedoor":"veranda","dusk":"dusk"}


def digest_asset(name):
    source=ROOT/"reports/qd19" if name in BOOKS else SHOTS
    if name in COAST:source=ROOT/"reports/qd20"
    if name in FRONT:source,name=ROOT/"portal/public",FRONT[name]
    b=(source/(name+".png")).read_bytes()
    assert b[:8]==b"\x89PNG\r\n\x1a\n" and struct.unpack(">II",b[16:24])==(1100,680),name
    return "data:image/png;base64,"+base64.b64encode(b).decode("ascii")


def catalog():
    people={}
    for line in read(ROOT/"society/src/main/resources/people.yml").splitlines():
        if line.startswith('  - "'):
            key,name,job,town,*_=line[5:].split("|")
            people[key]=[name,job,town]
    sky=read(ROOT/"cloud/src/main/java/org/qiandengji/hudpilot/SkyRole.java")
    for key,name,job in re.findall(r'^    ([A-Z]+)\("([^"]+)","([^"]+)"',sky,re.M):
        people[key.lower()]=[name,job,"浮空岛"]
    assert len(people)==40
    people.update(alia=["阿莉娅","公会文书","西街"],qiyue=["祁岳","试炼管理员","西街"])
    labels=dict(re.findall(r'\{"([A-Z_]+)","([^"]+)"\}',read(JAVA/"Vault.java")))
    topics={k:title for k,title in re.findall(r'new Project\("([^"]+)","([^"]+)"',read(JAVA/"Council.java"))}
    assert len(topics)==7
    first={key[1:]:[title,intro,opt1,opt2] for line in read(RES/"chronicles.txt").splitlines()
           if line.startswith("@") for key,title,intro,opt1,opt2,*_ in [line.split("|")]}
    trades=rows("trades.tsv")
    tasks=rows("practices.tsv")
    joint=rows("cooperation.tsv")
    assert joint.keys()==trades.keys() and len({w for parts in joint.values() for w in parts})==200
    relay=rows("relays.tsv")
    news=rows("ripples.tsv")
    assert len(trades)==40 and trades.keys()==first.keys()==tasks.keys()==relay.keys()==news.keys()
    witnesses=rows("aftermath.txt")
    replies={key:[] for key in trades}
    distinct=set()
    assert witnesses.keys()==trades.keys()
    for line in read(RES/"replies.tsv").splitlines():
        if not line or line.startswith("#"):continue
        key,n,title,discovery,byhand,byroad,token,handover,account,near,far=line.split("|")
        branch=len(replies[key])
        assert n==str(branch+1) and branch<2 and token in labels
        target,newsline=witnesses[key][2*branch:2*branch+2]
        assert target!=key and target in people
        distinct.update((title,discovery,byhand,byroad,handover,account,near,far))
        replies[key].append(dict(title=title,who=target,news=newsline,line=discovery,
                                  second=[byhand,byroad],item=labels[token],task=[handover,account],end=[near,far]))
    assert all(len(x)==2 for x in replies.values()) and len(distinct)==640
    outcomes={}
    for line in read(ROOT/"reports/qd19/outcomes.tsv").splitlines():
        if line.startswith("#"):continue
        topic,author,choice,state,near,item,gift,far,message=line.split("|")
        assert topic in topics and (author=="*" or author in trades) and choice in ("1","2")
        assert state in ("OPEN","ENOUGH","FINISHED","DEFERRED") and (item!="")==(state=="DEFERRED")
        assert near in people and far in people
        key="|".join([topic,author,choice,state])
        assert key not in outcomes
        outcomes[key]=[[near,labels[item] if item else "",gift],[far,"",message]]
    assert len(outcomes)==168
    for actor in trades:
        for topic in topics:
            for last in (1,2):
                for state in ("OPEN","ENOUGH","FINISHED","DEFERRED"):
                    pick=[outcomes.get(f"{topic}|{key}|{last}|{state}") for key in (actor,"*")]
                    assert all(who!=actor for who,*_ in (pick[0] or pick[1]))
    stores={}
    for k,(title,raw,n,out,m,cost,price,friend,words) in trades.items():
        col=tasks[k]
        stores[k]=dict(name=title,buy=labels[raw]+" ×"+n,sell=labels[out]+" ×"+m,friend=friend,
                       joint=joint[k],why=words,story=first[k],craft=col[0],learn=col[3:5],errand=relay[k][0],
                       ask=relay[k][3],follow=news[k][0],hook=news[k][2])
    posts={**rows("patrons.tsv"),**rows("rotations.tsv")}
    jobs={}
    all_jobs=json.loads(read(RES/"charter.json"))["quests"]+json.loads(read(RES/"duties.json"))
    for job in all_jobs:
        key=job["id"]
        actor,cause,link,opening,_=posts[key]
        jobs[key]=dict(title=job["title"],giver=actor,topic=topics[cause],after=link,opening=opening,
            badge=["青铜","黑铁","白银","黄金","白金","钻石"][job["rank"]],
            kind="轮值" if job.get("duty") else "工程" if job.get("project") else "市场",
            once=bool(job.get("once")),fame=job["fame"],coin=job["coins"],
            steps=[s["label"] for s in job["steps"]])
    assert len(jobs)==76 and all(j["after"] in jobs and j["giver"] in people for j in jobs.values())
    sites={}
    echoes=rows("echoes.tsv")
    for index,s in enumerate(json.loads(read(RES/"expeditions.json"))["sites"]):
        key=s["id"]
        scenes=[[r["name"],r["tip"]] for r in s["rooms"]]
        sites[key]=dict(title=s["name"],pos=s["gate"],rooms=scenes,photo="room"+chr(index+96) if index else "towermoss",
                        echo=echoes[key][:3] if index else [],relic=s.get("relic",""))
    assert len(sites)==16 and sum(len(s["rooms"]) for s in sites.values())==58
    reasons={}
    routes={}
    for line in read(SHOTS/"routes.tsv").splitlines():
        if not line or line.startswith("#"):continue
        if line.startswith("@"):
            n,text=line[1:].split("|")
            reasons[n]=text
        else:
            cause,wet,f,c,busy,shop,a,b,x,y=line.split("|")
            key="|".join([cause,wet,f,c,busy,shop])
            assert key not in routes and a!=b and a in echoes and b in echoes and cause in topics and shop in stores
            routes[key]=[a,b,x,y]
    assert len(routes)==4480 and all(x in reasons and y in reasons for a,b,x,y in routes.values())
    years={k:[] for k in ("quiet","market","expeditions","mixed")}
    for row in read(SHOTS/"calendar.tsv").splitlines():
        if not row or row.startswith("#"):continue
        mode,d,w,s,project,n,total,built,p,a,b=row.split("|")
        day,wet,season,progress,goal,finished=map(int,(d,w,s,n,total,built))
        track=years[mode]
        assert day==len(track)+1 and wet==int((day-1)%17<5)
        assert project in topics and {a,b,p}<=echoes.keys() and a!=b
        assert 0<=progress<goal and 0<=finished<season and goal==12+min(season-1,8)
        if track:
            prev=track[-1]
            assert season-prev[1] in (0,1) and 0<=finished-prev[5]<=season-prev[1]
            assert (project==prev[2])==(season==prev[1])
            assert progress>=prev[3] if season==prev[1] else progress==0
        track.append([wet,season,project,progress,goal,finished,p,a,b])
    assert all(len(y)==365 for y in years.values())
    return dict(people=people,stores=stores,replies=replies,outcomes=outcomes,sites=sites,topics=topics,jobs=jobs,routes=routes,reasons=reasons,years=years)


def main(target):
    data=catalog()
    assert {p.stem for p in SHOTS.glob("*.png")}==set(VIEWS)
    assert {p.stem for p in (ROOT/"reports/qd19").glob("*.png")}==set(BOOKS)
    assert {p.stem for p in (ROOT/"reports/qd20").glob("*.png")}==set(COAST)
    shots={n:digest_asset(n) for n in VIEWS+BOOKS+COAST+["dusk"]}
    template=read(BASE/"guide.html")
    out=template.replace("/*CATALOG*/",json.dumps(data,ensure_ascii=False,separators=(",",":")).replace("<",r"\u003c"))
    out=out.replace("/*PHOTOGRAPHS*/",json.dumps(shots,separators=(",",":"))).encode("utf8")
    target.write_bytes(out)
    print(len(shots),len(out),hashlib.sha256(out).hexdigest())


if __name__=="__main__":
    if len(sys.argv)!=2:raise SystemExit("python guild/preview.py path/to/qideng-guild-26.3-qd20.html")
    main(Path(sys.argv[1]))
