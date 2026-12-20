"""Two unprivileged protocol-777 children, independent receipts, optional loopback decisions.

Only synthetic choices and facts of this disposable fixture go to the local model.
The participants first enter a real public square. No teleport, console chat, game
command, item grant, access override or invented feedback drives the encounter.
"""
import http.client
import json
import math
import sys
import time
import uuid

from nearby import HostedPlayer, synthetic, environment, options, assert_clean, move
from replay import Client
from host.actions import center, walk_path, standing
from host.contract import IDENTITY, WORLD


def decide(prompt, choices, local):
    if not local:
        return next(iter(choices))
    # HTTPConnection bypasses proxy settings, never follows redirects, never reads credentials.
    schema={"type":"object","additionalProperties":False,"required":["choice"],
            "properties":{"choice":{"type":"string","enum":list(choices)}}}
    body={"model":"qwen4-35b-a3b-nvfp4","temperature":.45,"stream":False,"max_tokens":124,
          "chat_template_kwargs":{"enable_thinking":False},
          "response_format":{"type":"json_schema","json_schema":{"name":"outing","strict":True,"schema":schema}},
          "messages":[{"role":"system","content":"你是测试小镇的一位旅人，只从现场可行选项里选一个。没有工具调用能力。"},
                      {"role":"user","content":prompt+"\n"+json.dumps(choices,ensure_ascii=False)}]}
    conn=http.client.HTTPConnection("127.0.0.1",18110,timeout=4)
    try:
        started=time.monotonic()
        conn.request("POST","/v1/chat/completions",body=json.dumps(body).encode(),
                     headers={"Content-Type":"application/json","Connection":"close"})
        res=conn.getresponse()
        if res.status!=200:
            raise AssertionError(("no local decision",res.status))
        items=json.loads(res.read(65536))["choices"]
        if len(items)!=1 or items[0]["finish_reason"]!="stop" or items[0]["message"].get("tool_calls"):
            raise AssertionError("not one complete choice")
        row=json.loads(items[0]["message"]["content"])
        if type(row)!=dict or set(row)!={"choice"} or type(row["choice"])!=str or row["choice"] not in choices:
            raise AssertionError("not a synthetic allowed choice")
        elapsed=time.monotonic()-started
        if elapsed>4:
            raise AssertionError("late local choice")
        print("777 local choice",row["choice"],round(elapsed,3),flush=True)
        return row["choice"]
    finally:
        conn.close()


def two_seats(opts):
    lab,a=environment(opts)
    uid=str(Client(0,"QdOther").uuid)
    b=(a[0],a[1],"other_test","QdOther",uid)
    conf=lab.home/"plugins/QidengAgents/config.yml"
    text=conf.read_text("ascii")
    assert text.count("partners: true")==1
    text=text.replace("partners: true",
        f"  other_test:\n    account: QdOther\n    uuid: {uid}\n    nearby-chat: true\n    storage: []\npartners: true")
    conf.write_text(text,encoding="ascii")
    return lab,a,b


def proposals(row):
    f=row["facts"]
    x,y,z=standing(f["position"])
    steps={}
    for k,dx,dz in (("north",0,-1),("south",0,1),("west",-1,0)):
        for n in (4,3,2):
            goal=x+dx*n,y,z+dz*n
            route=walk_path(f,goal)
            if route and len(route)==n:
                steps[k]=list(goal)
                break
    return steps


def original_route(player,start,other,direction,goal,attempts=8):
    """Wait briefly for temporary pedestrian traffic, never change the agreed route."""
    expected=next(e for e in start["facts"]["entities"] if e["uuid"]==other)
    for i in range(attempts):
        if i:
            time.sleep(.18)
        row=player.observe()
        assert all(row[k]==start[k] for k in IDENTITY+WORLD), "participant changed"
        facts=row["facts"]
        assert any(e["uuid"]==other and e["entityId"]==expected["entityId"]
                   for e in facts["entities"]), "invited participant no longer visible"
        assert standing(facts["position"])==standing(start["facts"]["position"]), "meeting point changed"
        if proposals(row).get(direction)==goal:
            return row
    raise AssertionError("original proposal is no longer safe; did not dispatch movement")


def exercise(lab,a,b,local):
    lab.send("time set day")
    lab.send("weather clear")
    move(lab,"QdCity","0.5 71 0.5")
    move(lab,"QdOther","2.5 71 0.5")
    start=a.observe()
    start_other=b.observe()
    assert a.ready["leaseId"]!=b.ready["leaseId"] and start["worldUuid"]==start_other["worldUuid"]
    m=a.ready["bodyUuid"]
    n=b.ready["bodyUuid"]
    assert m!=n and start["facts"]["nearbyChat"] and start_other["facts"]["nearbyChat"]

    def say(p,other,text,ref="",denied=False):
        p.observe()
        listener=other.ready["bodyUuid"]
        qid=uuid.uuid4().hex
        r=p.act(qid,"say",target={"uuid":listener},args={"text":text,"replyTo":ref})
        if denied:
            assert r["status"]=="rejected" and r["reason"]=="conversation_rest",r["reason"]
            return
        assert r["status"]=="completed" and not r.get("replayed",False),r["reason"]
        sent=r["evidence"]["event"]
        assert sent["operationId"]==qid and sent["listenerUuid"]==listener
        heard=[e for e in other.call("listen")["events"] if e["type"]=="nearby_chat"
               and e["messageId"]==sent["messageId"]]
        assert len(heard)==1
        msg=heard[0]
        assert msg["speakerKind"]=="hosted_player" and msg["speakerUuid"]==p.ready["bodyUuid"]
        assert msg["text"].endswith(" "+text) and msg["listenerUuid"]==listener
        assert msg.get("replyTo","")==sent["replyTo"]==ref and msg["worldUuid"]==start["worldUuid"]
        return msg

    goals=proposals(start)
    assert goals, "no safe short route"
    directions={"north":"北","south":"南","west":"西"}
    choices={k:"请身边的旅人一起向"+directions[k]+"走几步。" for k in goals}
    direction=decide("在晴天的广场，你想认识身边的旅人并一起散步。选一个实际可走的方向。",choices,local)
    goal=goals[direction]
    offer=say(a,b,"往"+directions[direction]+"边散散步，一起吗？")
    assert offer["depth"]==0
    replies={"accept":"好啊，我跟上你。","agree":"好，别走太快，一起走。","decline":"我准备在这里歇一会儿。"}
    answer=decide("你想结伴走走，刚刚收到熟悉旅人的邀请，体力充足，选个合适的答复。",replies,local)
    reply=say(b,a,replies[answer],offer["messageId"])
    assert reply["depth"]==1
    print("PASS separate 777 sessions exchanged invitation and reply via identical message IDs",flush=True)
    if answer=="decline":
        raise AssertionError("partner declined; no movement attempted")
    original_route(a,start,n,direction,goal)
    led=a.act(uuid.uuid4().hex,"move",target={"at":goal})
    assert led["status"]=="completed" and led["evidence"]["steps"]>=2,led["reason"]
    before=b.observe()["facts"]
    assert any(e["uuid"]==m for e in before["entities"])
    assert math.dist(before["position"],center(goal))>2.5
    joined=b.act(uuid.uuid4().hex,"follow",target={"uuid":m})
    assert joined["status"]=="completed" and joined["evidence"]["steps"]>=1,joined["reason"]
    end=a.observe()["facts"]
    second=b.observe()["facts"]
    distance=math.dist(end["position"],second["position"])
    assert 1<=distance<=2.5 and any(e["uuid"]==n for e in end["entities"])
    print("PASS ordinary walk and follow",led["evidence"]["steps"],joined["evidence"]["steps"],
          "end distance",round(distance,2),flush=True)
    time.sleep(4.1)
    ack=say(a,b,"看到你跟上来了。",reply["messageId"])
    assert ack["depth"]==2
    say(b,a,"不应继续。",ack["messageId"],True)
    assert len([e for e in a.observe()["events"] if e["type"]=="nearby_chat"])==1
    assert not any(p.call("poll")["unresolvedRequestIds"] for p in (a,b))
    print("PASS reply depth bound, no additional speech, no unresolved action",flush=True)


def main():
    local="--local-model" in sys.argv
    if local:
        sys.argv.remove("--local-model")
    lab,one,two=two_seats(options())
    try:
        with lab.run(), synthetic(lab,one) as first, synthetic(lab,two) as second:
            with HostedPlayer(first) as a, HostedPlayer(second) as b:
                exercise(lab,a,b,local)
    finally:
        assert_clean(lab)


if __name__=="__main__":
    main()
