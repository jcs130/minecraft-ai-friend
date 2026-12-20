"""Buy from a real merchant after walking in from the doorway, only on the loopback lab."""
import math
from pathlib import Path
import sys
import time
import uuid

sys.path.insert(0,str(Path(__file__).resolve().parent))
import merchant
from merchant import t,trade


def buy(lab,player,town):
    style,x,y,expected=town
    key=f"s{style}0"
    uid=str(t._single(lab,f"qd_worker_{style}_0"))
    before=trade.events(lab)
    # Set up only the buyer at the inside of the original door. Leave the keeper and AI alone.
    t._move(lab,f"{x-15.5} {y} 21.5")
    t.yard.send(lab,"give QdCity emerald 1","Gave 1 .*QdCity",10)
    time.sleep(1.25)
    start=player.observe()
    world=start["worldUuid"]
    who=next(e for e in start["facts"]["entities"] if e["uuid"]==uid)
    identity=who["characterId"],who["bodyGeneration"],who["entityId"]
    assert identity[0]=="shop-"+uid and identity[1]>0

    def sample():
        row=player.observe()
        assert row["worldUuid"]==world
        f=row["facts"]
        owner=next((e for e in f["entities"] if e["uuid"]==uid),None)
        assert owner and (owner["characterId"],owner["bodyGeneration"],owner["entityId"])==identity,key
        return math.dist(f["position"],owner["position"])

    def act(verb,target=None,args=None,reject=None,transient=()):
        rid=uuid.uuid4().hex
        result=player.act(rid,verb,target=target or {"uuid":uid},args=args)
        again=player.call("receipt",requestId=result["requestId"])
        assert again["replayed"] and again["evidence"]==result["evidence"]
        assert again["status"]==result["status"] and again["reason"]==result["reason"]
        if reject:
            assert (result["status"],result["reason"])==("rejected",reject),(key,verb,result["reason"])
        elif result["status"]=="rejected" and result["reason"] in transient:
            # These exact preconditions are checked before sending the interaction.
            # Do not reissue a pending, failed, unknown or already sent action.
            print("PASS",key,verb,"not dispatched",result["reason"],flush=True)
            return None
        else:
            assert result["status"]=="completed",(key,verb,result["reason"])
        return result["evidence"]

    def approach(verb):
        total=0
        for _ in range(6):
            distance=sample()
            if distance<=2.5:
                proof=act(verb,transient=("entity_moved","out_of_reach"))
                if proof is not None: return total,proof
            else:
                proof=act("follow",transient=("no_visible_approach",))
                if proof is not None:
                    total+=proof["steps"]
                    continue
            time.sleep(.2)
        raise AssertionError((key,"no confirmed approach to original shopkeeper",verb))

    origin=sample()
    if origin>3.4:
        act("interact",reject="out_of_reach")
        assert trade.events(lab)==before
        print("PASS",key,"out of reach at door",round(origin,2),"no transaction",flush=True)
    sample()
    act("equip",{"slot":8},{"itemId":"minecraft:air"})
    walked,heard=approach("greet")
    assert heard["heard"] and heard["event"]["characterId"]==identity[0]
    more,_=approach("interact")
    walked+=more
    pane=player.observe()["facts"]["pane"]
    assert pane["type"]=="MERCHANT" and pane["uuid"]==uid
    offer=next(o for o in pane["offers"] if o["sell"]["itemId"]=="minecraft:"+expected
               and o["sell"].get("variant") and o["remaining"]>0 and len(o["buy"])==1
               and o["buy"][0]["itemId"]=="minecraft:emerald" and o["buy"][0]["count"]==1)
    receipt=act("trade",{"uuid":uid,"index":offer["index"],"revision":pane["revision"]},
                {"priceTag":offer["priceTag"],"itemId":"minecraft:"+expected})
    assert receipt["received"]==offer["sell"]["count"] and receipt["paid"]=={"minecraft:emerald":1}
    inventory=player.observe()["facts"]["inventory"]
    assert any(s.get("variant")==offer["sell"]["variant"] for s in inventory)
    assert not any(s["itemId"]=="minecraft:emerald" for s in inventory)
    assert trade.events(lab)==before+1
    print("PASS",key,"walked",walked,"steps to original keeper, one purchase",expected,flush=True)
    return walked


def main():
    trips=[]
    def visit(lab,p,town):
        trips.append(buy(lab,p,town))
    merchant.main(visit)
    assert len(trips)==3 and sum(trips)>0
    print("PASS reached the three original shops",trips,flush=True)


if __name__=="__main__":
    main()
