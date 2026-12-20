"""Exercise the deployable stdio process, rather than a test-only low-level player."""
import contextlib
import json
import os
from pathlib import Path
import tempfile
import time
import uuid

from replay import LocalPlayer, Peer, register, prepare_run, options, assert_clean
from host.client import HostedPlayer
from host.visit import Visit
from host.contract import operation


@contextlib.contextmanager
def synthetic(lab,seat,*,companion=False):
    """Provision only inside a newly guarded, disposable QidengAccess lab."""
    wire=LocalPlayer(*seat)
    try:
        wire.connect(before_auth=lambda p:register(lab,p))
        if companion:
            from partner import emit,step,buddy
            lab.send("tp QdCity 8.5 -60 8.5")
            lab.wait("Teleported QdCity")
            time.sleep(.7)
            emit(wire,"on")
            step(wire,lambda row:buddy(row).get("state")=="present","owner invited companion")
    finally:
        wire.close()
    lab.wait(seat[3]+" left the game",10)
    Peer(lab,seat[3])._guard()
    with tempfile.TemporaryDirectory() as tmp:
        tmp=Path(tmp)
        cfg=tmp/"local.json"
        auth=tmp/"access.local"
        auth.write_text(lab._access_accounts.passwords[seat[3]],"ascii")
        auth.chmod(0o600)
        cfg.write_text(json.dumps({"schemaVersion":1,"seatDirectory":str(seat[0]),"serverId":seat[1],
            "actorId":seat[2],"account":seat[3],"bodyUuid":seat[4],
            "stateDirectory":".","authFile":"access.local"}),"ascii")
        cfg.chmod(0o600)
        time.sleep(3)
        yield cfg


def run(lab,seat):
    with lab.run(),synthetic(lab,seat) as profile:
        with HostedPlayer(profile) as body:
            assert body.ready["unresolvedRequestIds"]==[]
            assert body.ready["bodyUuid"]==seat[4]
            lab.send("time set day")
            lab.send("tp QdCity 16.5 -60 8.5")
            lab.wait("Teleported QdCity")
            time.sleep(.55)
            lab.send("qdr spawn QdCity")
            lab.wait("P2 SPAWN loaded=12")
            lab.send("tp QdCity 7.5 -60 8.5")
            lab.wait("Teleported QdCity")
            time.sleep(.9)
            # End fixture setup. No request specifies a character, route, reply or location.
            start=body.observe()
            assert start["facts"]["position"]==[7.5,-60.,8.5]
            actions=[]
            def report(e):
                if e["phase"]=="result":
                    actions.append(e)
                    print("PROCESS",e["action"],e["status"],flush=True)
            goal=Visit()
            state=goal.run(body,report)
            print("PROCESS end",state,flush=True)
            assert state=="heard_resident" and actions[0]["action"]=="follow" and actions[-1]["action"]=="talk"
            end=body.observe()
            step=body.call("receipt",requestId=actions[0]["requestId"])
            rid=actions[-1]["requestId"]
            speech=body.call("receipt",requestId=rid)
            reply=speech["evidence"]["event"]
            assert "text" not in reply and reply["operationId"]==rid
            event=next(e for e in end["events"] if e.get("operationId")==rid and e["type"]=="resident_reply")
            assert event["uuid"]==goal.chosen[0] and event["text"] and event["seq"]==reply["seq"]
            assert step["evidence"]["steps"]>0 and step["evidence"]["before"]!=step["evidence"]["after"]
            print("PASS original receipt matched, actual walk",start["facts"]["position"],"to",end["facts"]["position"],
                  "heard",reply["characterId"],"speech kept transient",flush=True)
            # Unknown commands and stale submit fail closed. No injection point in stdio.
            bad=body.act(uuid.uuid4().hex,"command",args={"text":"list"})
            assert bad["reason"]=="unsupported_action"
            stale=operation(end,uuid.uuid4().hex,"observe")
            assert body.call("poll")["unresolvedRequestIds"]==[]
            assert body.call("cancel",requestId=rid)["status"]=="completed"
            assert goal.choose(end) is None
        assert body.proc.returncode==0
        time.sleep(4)
        with HostedPlayer(profile) as other:
            assert other.ready["generation"]>end["generation"]
            assert other.call("submit",request=stale)["reason"]=="stale_lease"
            assert other.call("receipt",requestId=rid)["evidence"]["event"]==reply
            assert not any(e.get("operationId")==rid for e in other.observe()["events"])
            print("PASS clean child exit, cleared transient speech, preserved receipt and denied stale call",flush=True)


if __name__=="__main__":
    lab,seat=prepare_run(options())
    try:
        run(lab,seat)
    finally:
        assert_clean(lab)
