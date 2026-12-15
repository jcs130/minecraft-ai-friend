"""No real account, chat session, player command or external LLM. Fresh loopback world only."""
import json
import shutil
import struct
import time
import uuid
from process_player import HostedPlayer, synthetic
from replay import prepare_run, options, assert_clean, Peer, string
from host.contract import operation
from frontier.world import provision
from commons import install


class Neighbor(Peer):
    def _receive(self, ident, buf):
        if self.phase=="play" and ident in (0x21,0x42):
            ident=0x7c
        return super()._receive(ident,buf)

    def say(self,line):
        self._guard()
        self._send(0x09,string(line)+struct.pack(">qq",int(time.time()*1000),0)+bytes(6))


def environment(args):
    lab,seat=prepare_run(args)
    provision(lab,args)
    install.provision(lab.home,install.artifacts(args.cache))
    for src,dest in (("commons-libraries","libraries"),("commons-lp","plugins/LuckPerms/libs")):
        if (args.cache/src).is_dir():
            shutil.copytree(args.cache/src,lab.home/dest,dirs_exist_ok=True)
    conf=lab.home/"plugins/QidengAgents/config.yml"
    conf.write_text(conf.read_text("ascii").replace("account: QdCity","account: QdCity\n    nearby-chat: true"),"ascii")
    return lab,seat


def move(lab,who,at):
    assert who in ("QdCity","QdOther")
    lab.send(f"tp {who} {at}")
    lab.wait("Teleported "+who,14)
    time.sleep(.5)


def routine(lab,p,peer):
    lab.send("time set day")
    lab.send("weather clear")
    move(lab,"QdCity","0.5 71 0.5")
    move(lab,"QdOther","2.5 71 0.5")
    me=p.ready["bodyUuid"]
    you=str(peer.uuid)
    row=p.observe()
    assert row["facts"]["nearbyChat"] and any(ent["uuid"]==you and ent["type"]=="minecraft:player"
            for ent in row["facts"]["entities"]),row["facts"]["position"]
    def letters():
        pack=p.call("listen")
        assert "inventory" not in pack["facts"] and pack["worldUuid"]==row["worldUuid"]
        return [e for e in pack["events"] if e["type"]=="nearby_chat"]
    peer.say("今天天气不错。")
    time.sleep(.25)
    peer.say("!@QdCity 这是公共喊话。")
    time.sleep(.25)
    peer.say("！@QdCity 不要把全角喊话当成近聊。")
    time.sleep(.28)
    peer.say("@QdCityPlus 不同的人")
    time.sleep(.25)
    peer.command("msg QdCity 不可提取私聊")
    time.sleep(.45)
    assert not letters()
    # Turn an ordinary player towards their personal partner. A gaze can
    # address a partner, but an explicit @account always takes priority.
    peer.command("partner on")
    peer.wait("右键查看伙伴手册",12)
    from host.actions import facing
    time.sleep(.45)
    # Use the player's actual rotation packet. The server's rotate-head packet is
    # a client-side look instruction and our tiny peer does not implement it.
    scene=p.observe()["facts"]
    player=next(e for e in scene["entities"] if e["uuid"]==you)
    # The other player's partner is not necessarily visible to our hosted account.
    # Read only this lab's one opt-in companion to aim the synthetic testing peer.
    import re
    lab.send("execute at QdOther run data get entity @e[tag=qd_private_companion,distance=..4,limit=1,sort=nearest] Pos")
    line=lab.wait(r"entity data: \[",8)
    loc=[float(n) for n in re.findall(r"(-?[0-9]+(?:\.[0-9]+)?)d",line.split("entity data:")[-1])]
    assert len(loc)==3 and all(abs(a-b)<4 for a,b in zip(player["position"],loc))
    print("PASS located the synthetic partner",flush=True)
    loc[1]+=1.3
    yaw,pitch=facing(player,loc)
    peer._send(0x20,struct.pack(">ffB",yaw,pitch,1))
    time.sleep(.3)
    peer.say("你好，你在忙什么？")
    peer.wait("〔伙伴〕",5)
    time.sleep(1.8)
    peer.say("@QdCity 你好，来看看云津里的铺子吗？")
    try:peer.wait("〔伙伴〕",.7)
    except TimeoutError:peer.check()
    else:raise AssertionError("a directed player message woke the companion too")
    print("PASS explicit player addressee suppresses partner gaze response",flush=True)
    time.sleep(.6)
    seen=letters()
    assert len(seen)==1 and "云津里" in seen[0]["text"] and seen[0]["addressed"]
    note=seen[0]
    assert note["speakerUuid"]==you and note["listenerUuid"]==me and "position" in note
    assert note["messageId"]==letters()[0]["messageId"] and note["depth"]==0
    print("PASS only a local, directed player packet enters the role inbox",flush=True)
    def send(body,ref="",which=None):
        p.observe()
        q=operation(p.latest,uuid.uuid4().hex,"say",target={"uuid":which or you},args={"text":body,"replyTo":ref})
        return q,p.call("submit",request=q)
    assert send("!不能喊话")[1]["reason"]=="unsafe_chat_text"
    assert send("测试",str(uuid.uuid4()))[1]["reason"]=="not_addressed_or_stale"
    assert send("测试","",me)[1]["reason"]=="target_not_visible"
    q,r=send("去看看吧，我在路标旁。",note["messageId"])
    assert r["status"]=="completed",(r["status"],r["reason"])
    event=r["evidence"]["event"]
    assert event["listenerUuid"]==you and event["operationId"]==r["requestId"] and event["replyTo"]==note["messageId"]
    assert event["messageId"]!=note["messageId"] and event["scope"]=="nearby" and "text" not in event
    peer.wait("我在路标旁")
    replay=p.call("submit",request=q)
    assert replay["replayed"] and replay["evidence"]==r["evidence"]
    assert send("不应再次回答",note["messageId"])[1]["reason"]=="not_addressed_or_stale"
    assert send("太快了")[1]["reason"]=="nearby_cooldown"
    try:peer.wait("我在路标旁",.6)
    except TimeoutError:peer.check()
    else:raise AssertionError("a replay wrote to chat")
    print("PASS ordinary client heard one response, same message ID, no duplicate and no command",flush=True)
    move(lab,"QdOther","54.5 78 0.5")
    peer.say("@QdCity 小镇外")
    time.sleep(1)
    assert not any("小镇外" in e["text"] for e in letters())
    assert send("看不见了")[1]["reason"]=="target_not_visible"
    print("PASS no remote eavesdropping or out-of-scene dispatch",flush=True)


def main():
    lab,seat=environment(options())
    try:
        with lab.run(),synthetic(lab,seat) as profile,HostedPlayer(profile) as p:
            peer=Neighbor(lab,"QdOther").start()
            peer.wait("首次 /register")
            peer.register()
            peer.wait("验证通过",20)
            peer.wait("栖灯手册",20)
            routine(lab,p,peer)
            peer.close()
            lab.wait("QdOther left the game",12)
            assert not any(e["type"]=="nearby_chat" for e in p.call("listen")["events"])
            print("PASS lifecycle revoked previous speaker",flush=True)
            lab.send("save-all flush")
            lab.wait(r"Saved the game|Saved the world",30)
            assert p.call("poll")["unresolvedRequestIds"]==[]
    finally:
        assert_clean(lab)


if __name__=="__main__":
    main()
