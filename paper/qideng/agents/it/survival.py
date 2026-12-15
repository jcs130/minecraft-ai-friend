"""Ordinary player survival on a fresh disposable realm. No registered NPC is altered."""
import time
import uuid
from replay import (prepare_run, options, LocalPlayer, register, Controller, Actions, operation, assert_clean)


def run_fixture(test,*,storage=(),extras=()):
    lab,seat=prepare_run(options(),storage,extras)
    try:
        with lab.run():
            wire=LocalPlayer(*seat)
            driver=controller=None
            try:
                wire.connect(before_auth=lambda p: register(lab,p))
                lab.send("time set day")
                lab.send("tp QdCity 8.5 -60 8.5")
                lab.wait("Teleported QdCity")
                time.sleep(.6)
                assert wire.read()["facts"]["position"]==[8.5,-60.,8.5]
                driver=Actions(wire)
                controller=Controller(driver,lab.home/"player.sqlite3")
                def perform(verb,target=None,args=None,*,expect="completed",reason=None):
                    q=operation(wire.read(),uuid.uuid4().hex,verb,target=target,args=args)
                    r=controller.execute(q)
                    print("777",verb,r["status"],r["reason"],r["evidence"].get("sequence"),flush=True)
                    if r["status"]!=expect or (reason and reason!=r["reason"]):
                        print("evidence",r["evidence"],flush=True)
                        if not wire.stop.is_set():
                            row=wire.read()
                            print("end", {k:v for k,v in row["facts"].items() if k not in ("walkCells","blocks")},
                                  row["events"][-4:],flush=True)
                    assert r["status"]==expect and (not reason or r["reason"]==reason)
                    assert controller.execute(q)["replayed"]
                    assert controller.result(q["requestId"])["status"]==expect
                    return r["evidence"]
                test(lab,wire,perform)
            finally:
                if controller:
                    controller.close()
                wire.close()
                time.sleep(1)
    finally:
        assert_clean(lab)


def run(lab,wire,do):
    lab.send("difficulty normal")
    lab.send("give QdCity minecraft:bread 2")
    time.sleep(.45)
    do("equip",{"slot":0},{"itemId":"minecraft:bread"})
    do("eat",args={"itemId":"minecraft:bread"},expect="rejected",reason="not_hungry")
    lab.send("effect give QdCity minecraft:hunger 10 230 true")
    until=time.monotonic()+10
    while wire.read()["facts"]["food"]>17:
        if time.monotonic()>until:
            raise AssertionError(("The test account needs hunger.",wire.read()["facts"]["food"]))
        time.sleep(.22)
    lab.send("effect clear QdCity")
    time.sleep(.3)
    food=do("eat",args={"itemId":"minecraft:bread"})
    assert food["consumed"]==1 and food["foodAfter"]>food["foodBefore"]
    assert wire.read()["facts"]["inventory"][0]["count"]==1
    print("PASS real consume event, item count -1 and hunger restored",flush=True)
    lab.send("summon minecraft:cow 12.5 -60 8.5 {NoAI:1b,Silent:1b}")
    time.sleep(.6)
    def identify(name):
        return next(e for e in wire.read()["facts"]["entities"] if e["type"]=="minecraft:"+name)
    friend={"uuid":identify("cow")["uuid"]}
    follow=do("follow",friend)
    assert follow["reached"] and follow["steps"]>=1
    do("attack",friend,expect="rejected",reason="not_hostile")
    print("PASS follow a live body, avoid contact, refuse non-hostile target",flush=True)
    x,y,z=wire.read()["facts"]["position"]
    lab.send(f"summon minecraft:husk {x} {y} {z+2} {{NoAI:1b,Silent:1b}}")
    time.sleep(.8)
    target={"uuid":identify("husk")["uuid"]}
    damage=do("attack",target)
    assert damage["event"]["uuid"]==target["uuid"] and damage["event"]["damage"]>0
    print("PASS one validated hit and original receipt after replay",flush=True)


if __name__=="__main__":
    run_fixture(run)
