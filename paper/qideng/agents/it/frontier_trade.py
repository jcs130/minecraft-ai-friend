"""Use real stalls and specialty offers in a disposable Frontier world via a hosted player."""
import math
import re
import sys
import time
import uuid
from process_player import synthetic, HostedPlayer
from replay import prepare_run, options, assert_clean
from host.actions import center, walk_routes, find_entity
from frontier.world import provision
from commons.life_check import _move, _settled, _single, TOWNS


def events(lab):
    lab.send("trail status")
    return int(re.search(r"tradeEvents=(\d+)",lab.wait("FRONTIER homes=",12))[1])


def witnessed(player,original,event):
    row=player.observe()
    assert row["worldUuid"]==original["worldUuid"] and row["worldKey"]==original["worldKey"]
    facts=row["facts"]
    body=event["uuid"]
    who=find_entity(facts,body)
    assert who and who["entityId"]==find_entity(original["facts"],body)["entityId"]
    assert (who["type"]=="minecraft:villager" and not who["hostile"]
            and who["characterId"]==event["characterId"]=="shop-"+body
            and who["bodyGeneration"]==event["bodyGeneration"]>0)
    return facts,math.dist(who["position"],facts["position"])


def open_counter(player,act,original,event,drift=False):
    target={"uuid":event["uuid"],"generation":event["bodyGeneration"],"characterId":event["characterId"]}
    facts,distance=witnessed(player,original,event)
    if drift and distance<=2.95:
        # The test visitor really steps away on surveyed ground, without moving the merchant.
        merchant=find_entity(facts,target["uuid"])
        spots=sorted((abs(4.15-math.dist(center(point),merchant["position"])),len(route),point) for point,route in walk_routes(facts).items()
                     if 0<len(route)<=5 and 3.55<=math.dist(center(point),merchant["position"])<4.75)
        assert spots, "no surveyed route for the distance test"
        act("move",{"at":list(spots[0][2])})
        facts,distance=witnessed(player,original,event)
        assert distance>2.95, ("distance test did not leave reach",distance,spots[0])
    if distance>2.95:
        before=distance
        assert facts["onGround"] and not facts.get("inWater") and facts["menu"]=="CRAFTING"
        assert facts["alive"] and not facts.get("cursor") and not any(
            e["hostile"] and math.dist(e["position"],facts["position"])<6 for e in facts["entities"])
        proof=act("follow",target)
        facts,distance=witnessed(player,original,event)
        assert proof["uuid"]==target["uuid"] and proof["steps"]>=1 and distance<before
        print("PASS same shop body ordinary approach",round(before,2),round(distance,2),flush=True)
    assert distance<=2.95, "shop still out of reach; no interaction dispatched"
    act("interact",target)


def purchase(lab,player,town,*,drift=False):
    style,x,y,expected=town
    def act(action,target,args=None):
        result=player.act(uuid.uuid4().hex,action,target=target,args=args)
        assert result["status"]=="completed", (action,result["status"],result["reason"])
        first=player.call("receipt",requestId=result["requestId"])
        assert first["replayed"] and first["evidence"]==result["evidence"]
        return result["evidence"]
    _move(lab,f"{x+.5} {y} 18.5")
    _settled(lab,x,False)
    time.sleep(1.4)
    tag=f"qd_worker_{style}_0"
    body=str(_single(lab,tag))
    # Only the isolated fixture positions the synthetic customer and provides a single emerald.
    lab.send("execute at @e[tag="+tag+",limit=1] run tp QdCity ~ ~ ~0.8")
    lab.wait("Teleported QdCity",15)
    lab.send("give QdCity emerald 1")
    lab.wait("Gave 1 .*QdCity",10)
    time.sleep(.8)
    start=player.observe()["facts"]
    assert any(e["uuid"]==body and e["type"]=="minecraft:villager" for e in start["entities"])
    assert not any(item["slot"]==8 for item in start["inventory"])
    act("equip",{"slot":8},{"itemId":"minecraft:air"})
    original=player.observe()
    heard=act("greet",{"uuid":body})
    assert heard["heard"] and heard["event"]["characterId"]=="shop-"+body
    print("PASS",style,"shop owner greeted by native gesture, identity and generation confirmed",flush=True)
    assert heard["event"]["uuid"]==body
    open_counter(player,act,original,heard["event"],drift)
    actual=player.observe()["facts"]
    pane=actual["pane"]
    assert pane["type"]=="MERCHANT" and pane["uuid"]==body
    offer=next(o for o in pane["offers"] if o["sell"]["itemId"]=="minecraft:"+expected and
               o["sell"].get("variant") and len(o["buy"])==1 and o["buy"][0]["itemId"]=="minecraft:emerald"
               and o["buy"][0]["count"]==1 and o["remaining"]>0)
    count=events(lab)
    receipt=act("trade",{"uuid":body,"index":offer["index"],"revision":pane["revision"]},
                {"priceTag":offer["priceTag"],"itemId":"minecraft:"+expected})
    assert receipt["received"]==offer["sell"]["count"] and receipt["paid"]=={"minecraft:emerald":1}
    own=player.observe()["facts"]["inventory"]
    assert any(s.get("variant")==offer["sell"]["variant"] for s in own)
    assert not any(s["itemId"]=="minecraft:emerald" for s in own)
    lab.send("data get entity QdCity Inventory")
    inv=lab.wait("QdCity has the following entity data:")
    assert inv.count(f'"qidengfrontier:speciality": "{style}/0"')==1
    assert events(lab)==count+1
    print("PASS",style,"one emerald paid, actual registered specialty",expected,"one Frontier receipt",flush=True)


if __name__=="__main__":
    drift="--drift" in sys.argv
    if drift:
        sys.argv.remove("--drift")
    args=options()
    lab,seat=prepare_run(args)
    provision(lab,args)
    folder=lab.home/"plugins/QidengResidents"
    folder.mkdir()
    (folder/"config.yml").write_text("frontier-shops: true\ntown-life: true\n","ascii")
    try:
        with lab.run(),synthetic(lab,seat) as profile,HostedPlayer(profile) as p:
            lab.send("time set day")
            lab.send("weather clear")
            for town in TOWNS:
                purchase(lab,p,town,drift=drift and town[0]==0)
    finally:
        assert_clean(lab)
