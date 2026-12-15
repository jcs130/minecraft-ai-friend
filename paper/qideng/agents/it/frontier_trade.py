"""Use real stalls and specialty offers in a disposable Frontier world via a hosted player."""
import re
import time
import uuid
from process_player import synthetic, HostedPlayer
from replay import prepare_run, options, assert_clean
from frontier.world import provision
from commons.life_check import _move, _settled, _single, TOWNS


def events(lab):
    lab.send("trail status")
    return int(re.search(r"tradeEvents=(\d+)",lab.wait("FRONTIER homes=",12))[1])


def purchase(lab,player,town):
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
    player.observe()
    heard=act("greet",{"uuid":body})
    assert heard["heard"] and heard["event"]["characterId"]=="shop-"+body
    print("PASS",style,"shop owner greeted by native gesture, identity and generation confirmed",flush=True)
    who=next(e for e in player.observe()["facts"]["entities"] if e["uuid"]==body)
    assert who["bodyGeneration"]>0 and who["characterId"]=="shop-"+body
    act("interact",{"uuid":body})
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
                purchase(lab,p,town)
    finally:
        assert_clean(lab)
