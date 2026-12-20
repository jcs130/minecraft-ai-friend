"""Verify world transitions, fresh sampling and death on the same real connection."""
import time
import uuid
from partner import buddy, step, emit
from replay import LocalPlayer, Controller, Actions, operation, register, prepare_run, options, assert_clean


def run(lab, seat):
    with lab.run():
        wire=LocalPlayer(*seat)
        try:
            wire.connect(before_auth=lambda p:register(lab,p))
            lab.send("time set day")
            lab.send("tp QdCity 8.5 -60 8.5")
            lab.wait("Teleported QdCity")
            time.sleep(.6)
            emit(wire,"on")
            o=step(wire,lambda r:buddy(r).get("state")=="present","arrival")
            world=o["worldKey"]
            p=buddy(o)
            for _ in range(12):
                o=wire.read(False)
            controller=Controller(Actions(wire),lab.home/"lifecycle.sqlite")
            try:
                late=operation(o,uuid.uuid4().hex,"move",target={"at":[9,-60,8]},timeout=29000)
                lab.send("execute in minecraft:the_end run tp QdCity 8.5 150 8.5")
                lab.wait("Teleported QdCity",12)
                lab.send("execute in minecraft:the_end run fill 4 145 4 12 145 12 stone")
                lab.wait("filled",9)
                lab.send("execute in minecraft:the_end run tp QdCity 8.5 146 8.5")
                lab.wait("Teleported QdCity",8)
                time.sleep(.9)
                current=step(wire,lambda s:s["worldKey"]=="minecraft:the_end" and buddy(s).get("generation",0)>p["generation"],"world handoff",12)
                assert current["sequence"]>o["sequence"] and current["worldUuid"]!=o["worldUuid"]
                assert current["bodyUuid"]==o["bodyUuid"] and buddy(current)["actorId"]==p["actorId"]
                assert not current["facts"]["companion"]["careConsent"]
                denied=controller.execute(late)
                assert (denied["status"],denied["reason"])==("rejected","body_or_world_changed"),denied["reason"]
                print("PASS dimension handoff",world,current["worldKey"],"sequence",o["sequence"],current["sequence"],flush=True)
                lab.send("execute in minecraft:overworld run tp QdCity 8.5 -60 8.5")
                lab.wait("Teleported QdCity",10)
                time.sleep(.7)
                back=step(wire,lambda s:s["worldKey"]==world and buddy(s).get("generation",0)>buddy(current)["generation"],"return")
                assert back["worldUuid"]==o["worldUuid"] and back["sequence"]>current["sequence"]
                print("PASS return same player, new partner body, old operation rejected", flush=True)
                lab.send("spawnpoint QdCity 8 -60 8")
                lab.send("kill QdCity")
                death=step(wire,lambda s:not s["facts"]["alive"],"dead")
                assert buddy(death)=={}
                assert controller.execute(operation(death,uuid.uuid4().hex,"move",target={"at":[9,-60,8]}))["reason"]=="not_alive"
                respawn=controller.execute(operation(death,uuid.uuid4().hex,"respawn"))
                assert respawn["status"]=="completed",respawn["reason"]
                s=step(wire,lambda r:r["facts"]["alive"] and buddy(r).get("generation",0)>buddy(back)["generation"],"new life")
                assert s["bodyUuid"]==o["bodyUuid"] and s["sequence"]>death["sequence"]
                assert buddy(s)["actorId"]==p["actorId"] and not buddy(s)["careConsent"]
                print("PASS dead blocks actions, protocol respawn and fresh companion generation",flush=True)
            finally:
                controller.close()
        finally:
            wire.close()


if __name__=="__main__":
    lab,seat=prepare_run(options())
    try:
        run(lab,seat)
    finally:
        assert_clean(lab)
