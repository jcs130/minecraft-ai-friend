"""Real 777 ordinary account against a disposable loopback Paper, including auth."""
from pathlib import Path
import os
import re
import shutil
import sys
import time

BASE=Path(__file__).resolve().parents[2]
sys.path[:0]=[str(BASE/"agents"),str(BASE/"core/it"),str(BASE/"access"),str(BASE)]
from lab import Lab, options, build, Client
from accounts import provision, artifacts
from peer import prepare, assert_clean, Peer
from host.wire777 import LocalPlayer, string
from host.contract import Controller,operation
from host.actions import Actions
import uuid


def prepare_run(args,storage=(),extras=()):
    roles = [BASE/mod/"build"/("qideng-"+mod+".jar") for mod in ("residents","growth","agents")]
    jars=artifacts(args.cache)
    lab=Lab(args,extra=roles+list(extras))
    prepare(lab)
    wl=lab.home/"whitelist.json"
    provision(lab.home,jars)
    assert wl.read_text("ascii").strip()=="[]"
    cache=args.cache/"auth-libraries"
    if cache.is_dir():
        shutil.copytree(cache,lab.home/"libraries")
    folder=lab.home/"plugins/QidengAgents"
    folder.mkdir()
    body=str(Client(0,"QdCity").uuid)
    import json
    stores=json.dumps(list(storage))
    (folder/"config.yml").write_text("realm: test-city\nhosted:\n  kirito_test:\n    account: QdCity\n    uuid: "+body+"\n    storage: "+stores+"\npartners: true\n","ascii")
    return lab,(folder/"host","test-city","kirito_test","QdCity",body)


def register(lab,wire):
    # Registration is only for this freshly created synthetic Lab whitelist.
    name=wire.expected["account"]
    Peer(lab,name)._guard()
    assert wire.socket.getpeername()==("127.0.0.1", lab.port)
    try:
        wire._query("hello",False,.85)
    except TimeoutError:
        print("PASS no lease before login",flush=True)
    else:
        raise AssertionError("session issued before authentication")
    state=lab._access_accounts
    pw=state.generate()
    state.passwords[name]=pw
    wire._packet(7,string("register "+pw+" "+pw))


def run(wire,lab):
    lab.send("time set day")
    lab.send("tp QdCity 8.5 -60 8.5")
    lab.wait("Teleported QdCity")
    lab.send("give QdCity minecraft:dirt 6")
    lab.send("give QdCity minecraft:oak_log 2")
    time.sleep(.8)
    ctrl=Controller(Actions(wire),lab.home/"synthetic-journal.sqlite3")
    proof=[]
    def call(verb,target=None,args=None,want="completed",reason=None):
        current=wire.read()
        q=operation(current,uuid.uuid4().hex,verb,target=target,args=args)
        result=ctrl.execute(q)
        print("777",verb,result["status"],result["reason"],"seq",result["evidence"].get("sequence"),flush=True)
        if result["status"]!=want:
            print("disposition",wire.failure,"lastAck",wire.last_ack,"result",result["evidence"],flush=True)
            if not wire.stop.is_set():
                s=wire.read()
                print("end state",s["facts"].get("focus"),s["facts"]["inventory"],s["events"][-3:],flush=True)
        assert result["status"]==want and (reason is None or result["reason"]==reason)
        assert ctrl.execute(q)["replayed"]
        assert ctrl.result(q["requestId"])["status"]==want
        assert ctrl.execute({**q,"args":{"changed":True}})["reason"]=="request_conflict"
        proof.append(q)
        return result["evidence"]
    try:
        start=call("observe")["facts"]
        print("start",start["position"],start["onGround"],"cells",len(start["walkCells"]),start["inventory"],flush=True)
        assert start["inventory"][0]["count"]==6
        moved=call("move",{"at":[9,-60,8]})
        assert moved["before"]==[8.5,-60.,8.5] and moved["after"]==[9.5,-60.,8.5]
        call("move",{"at":[105,-60,8]},want="rejected",reason="no_visible_path")
        call("equip",{"slot":1},{"itemId":"minecraft:oak_log"})
        call("equip",{"slot":0},{"itemId":"minecraft:dirt"})
        assert call("look",{"at":[10,-61,8]})["focus"]["at"]==[10,-61,8]
        print("PASS move/equip/look + idempotent receipt/conflict",flush=True)
        placed=call("place",{"at":[10,-60,8]},{"itemId":"minecraft:dirt"})
        assert placed["consumed"]==1 and placed["event"]["at"]==[10,-60,8]
        assert placed["event"]["occurredAt"]>0 and placed["event"]["block"]=="minecraft:dirt"
        assert wire.read()["facts"]["focus"]["at"]==[10,-60,8]
        mined=call("mine",{"at":[10,-60,8]},{"itemId":"minecraft:dirt"})
        assert mined["event"]["at"]==[10,-60,8]
        time.sleep(.35)
        assert call("look",{"at":[9,-61,7]})["focus"]["at"]==[9,-61,7]
        print("PASS visible supporting face, placed once, mined once",flush=True)
        lab.send("qdr spawn QdCity")
        lab.wait("P2 SPAWN loaded=12")
        time.sleep(.9)
        npc=next(e for e in wire.read()["facts"]["entities"] if e.get("characterId")=="r01")
        answer=call("talk",{"uuid":npc["uuid"],"generation":npc["bodyGeneration"]},{"topic":"work"})
        assert answer["event"]["characterId"]=="r01"
        print("PASS resident proof from player-scoped event",flush=True)
        return proof
    finally:
        ctrl.close()


def check(lab,seat):
    with lab.run():
        wire=LocalPlayer(*seat)
        try:
            wire.connect(before_auth=lambda p: register(lab,p))
            initial=wire.read()
            print("PASS ordinary",initial["account"],initial["worldKey"],initial["facts"]["position"],list(initial["facts"]),flush=True)
            assert initial["bodyUuid"]==seat[-1] and initial["generation"]>0
            try:
                LocalPlayer(*seat).connect()
            except RuntimeError as err:
                assert "seat unavailable" in str(err)
            else:
                raise AssertionError("duplicate seat opened")
            assert wire.read()["leaseId"]==initial["leaseId"]
            print("PASS unique live seat",flush=True)
            proof=run(wire,lab)
        finally:
            wire.close()
        time.sleep(4)
        other=LocalPlayer(*seat)
        try:
            Peer(lab,"QdCity")._guard()
            other.connect(lab._access_accounts.passwords["QdCity"])
            resumed=other.read()
            assert resumed["leaseId"]!=initial["leaseId"] and resumed["generation"]>initial["generation"]
            assert resumed["bodyUuid"]==initial["bodyUuid"] and resumed["worldKey"]==initial["worldKey"]
            ctrl=Controller(Actions(other),lab.home/"synthetic-journal.sqlite3")
            try:
                assert ctrl.execute(proof[1])["reason"]=="stale_lease"
                assert ctrl.result(proof[1]["requestId"])["status"]=="completed"
            finally:
                ctrl.close()
            print("PASS same body fresh generation, original result readable, stale lease denied",flush=True)
        finally:
            other.close()
            time.sleep(2)


if __name__=="__main__":
    lab,seat=prepare_run(options())
    try:
        check(lab,seat)
    finally:
        assert_clean(lab)
        print("PASS no login material in logs",flush=True)
