"""One synthetic traveller. Charged trades, transfers and 2x2/3x3 crafting via ordinary packets."""
import time
from survival import run_fixture
from host.actions import count,stack


def run(lab,wire,do):
    lab.send("give QdCity minecraft:oak_log 3")
    lab.send("give QdCity minecraft:cobblestone 9")
    lab.send("give QdCity minecraft:emerald 3")
    lab.send("setblock 10 -60 8 barrel")
    lab.send("setblock 7 -60 8 crafting_table")
    lab.send("setblock 8 -60 10 chest")
    time.sleep(.6)
    def view():
        return wire.read(False)["facts"]
    def rev():
        return {"revision":view()["menuRevision"]}
    def amount(kind):
        return count(view()["inventory"],"minecraft:"+kind)
    def where(kind):
        return next(s for s in view()["inventory"] if s["itemId"]=="minecraft:"+kind)["slot"]
    oak="minecraft:oak_planks"
    table="minecraft:crafting_table"
    barrel="minecraft:barrel"
    bench_at=[7,-60,8]
    shelf_at=[10,-60,8]
    assert amount("oak_log")==3
    do("open",{"at":bench_at},{"itemId":table},expect="rejected",reason="empty_hand_required")
    do("equip",{"slot":8},{"itemId":"minecraft:air"})
    do("open",{"at":[8,-60,10]},{"itemId":"minecraft:chest"},expect="rejected",reason="storage_not_designated")
    assert not wire.window
    original=rev()
    do("craft",original,{"itemId":"minecraft:furnace"},expect="rejected",reason="workbench_required")
    assert {"itemId":oak,"count":4} in do("observe")["facts"]["craftOptions"]
    made=do("craft",original,{"itemId":oak})
    assert made["crafted"]==4 and made["used"]=={"minecraft:oak_log":1}
    assert amount("oak_log")==2 and amount("oak_planks")==4
    do("hotbar",{**rev(),"slot":where("oak_planks")},{"itemId":oak,"hotbar":7})
    assert stack(view()["inventory"],7)["count"]==4
    print("PASS 2x2 recipe, cursor cleared, raw inventory to hotbar, blocked undesignated chest",flush=True)

    opened=do("open",{"at":shelf_at},{"itemId":barrel})
    assert opened["menu"]=="BARREL" and opened["at"]==shelf_at
    do("transfer",{**rev(),"slot":7},{"direction":"deposit","itemId":oak,"count":3},
       expect="rejected",reason="stack_changed_or_special")
    deposited=do("transfer",{**rev(),"slot":7},{"direction":"deposit","itemId":oak,"count":4})
    assert deposited["transferred"]==4 and not amount("oak_planks")
    prev=rev()
    do("close",prev)
    do("open",{"at":shelf_at},{"itemId":barrel})
    assert prev!=rev()
    item=view()["pane"]["slots"][0]
    assert item["itemId"]==oak and item["count"]==4
    pull={"direction":"withdraw","itemId":oak,"count":4}
    do("transfer",{**prev,"slot":item["slot"]},pull,expect="rejected",reason="stale_screen")
    do("transfer",{**rev(),"slot":item["slot"]},pull)
    assert amount("oak_planks")==4 and view()["pane"]["slots"]==[]
    do("close",rev())
    print("PASS physical storage +4, reopen, reject stale revision, withdraw exactly once",flush=True)

    if stack(view()["inventory"],8):
        empty=next(i for i in range(9) if not stack(view()["inventory"],i))
        do("equip",{"slot":empty},{"itemId":"minecraft:air"})
    do("open",{"at":bench_at},{"itemId":table})
    made=do("craft",rev(),{"itemId":"minecraft:furnace"})
    assert made["crafted"]==1 and made["event"]["type"]=="craft" and amount("cobblestone")==1
    assert amount("furnace")==1 and not view().get("cursor")
    do("craft",rev(),{"itemId":"minecraft:furnace"},expect="rejected",reason="materials_missing")
    do("close",rev())
    print("PASS actual workbench consumes 8, creates one furnace, refuses second",flush=True)

    lab.send('summon villager 8.5 -60 6.5 {NoAI:1b,Silent:1b,VillagerData:{profession:"minecraft:farmer",level:2,type:"minecraft:plains"},Offers:{Recipes:[{buy:{id:"minecraft:emerald",count:1},sell:{id:"minecraft:bread",count:3},maxUses:15,uses:0}]}}')
    time.sleep(.6)
    npc=next(e for e in wire.read()["facts"]["entities"] if e["type"]=="minecraft:villager"
             and e["position"][:3]==[8.5,-60,6.5])
    do("interact",{"uuid":npc["uuid"]})
    pane=do("observe")["facts"]["pane"]
    assert pane["type"]=="MERCHANT" and pane["uuid"]==npc["uuid"]
    target={**rev(),"uuid":npc["uuid"],"index":0}
    choice={"itemId":"minecraft:bread","priceTag":pane["offers"][0]["priceTag"]}
    do("trade",target,{**choice,"priceTag":"invalid"},expect="rejected",reason="quote_changed")
    assert amount("emerald")==3 and not amount("bread")
    deal=do("trade",target,choice)
    assert deal["received"]==3 and deal["paid"]=={"minecraft:emerald":1}
    assert amount("emerald")==2 and amount("bread")==3 and not wire.window
    assert not view().get("cursor")
    print("PASS one real transaction, one emerald for three bread, authenticated merchant, no repeated charge",flush=True)


if __name__=="__main__":
    run_fixture(run,storage=("minecraft:overworld@10,-60,8",))
