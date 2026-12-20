"""Protocol 777 real walking up, down and through a changed crossing."""
from survival import run_fixture
from host.actions import walk_path, step_pairs
import time


def run(lab,wire,do):
    start=(8,-60,8)
    high=(9,-59,8)
    end=(10,-60,8)
    lab.send("fill 9 -60 5 9 -60 11 minecraft:stone")
    time.sleep(.35)
    initial=wire.corrections
    f=wire.read()["facts"]
    print("start",f["position"],f["onGround"],"edges",len(f["stepEdges"]),flush=True)
    assert (start,high) in step_pairs(f)
    assert walk_path(f,end) is None and list(end) not in f["walkCells"]
    do("move",{"at":list(end)},expect="rejected",reason="no_visible_path")
    print("PASS blind side excluded; observe again after climbing")
    def cross(goal):
        up=do("move",{"at":list(high)})
        assert up["steps"]==up["elevationSteps"]==1
        assert up["after"]==[9.5,-59.,8.5]
        current=wire.read()["facts"]
        assert walk_path(current,goal)==[goal]
        proof=do("move",{"at":list(goal)})
        assert proof["steps"]==proof["elevationSteps"]==1
        return proof
    proof=cross(end)
    assert proof["after"]==[10.5,-60.,8.5]
    assert wire.corrections==initial
    print("PASS normal terrain traversal +1 -1",proof["after"])
    # The old observation cannot authorize a jump through a new beam.
    lab.send("fill 9 -57 5 9 -57 11 minecraft:stone")
    time.sleep(.35)
    blocked=wire.read()["facts"]
    assert list(high) in blocked["walkCells"] and (end,high) not in step_pairs(blocked)
    do("move",{"at":list(high)},expect="rejected",reason="no_visible_path")
    assert wire.read()["facts"]["position"]==proof["after"]
    lab.send("fill 9 -57 5 9 -57 11 minecraft:air")
    time.sleep(.35)
    proof=cross(start)
    assert wire.corrections==initial
    assert proof["after"]==[8.5,-60.,8.5]
    print("PASS changed and cleared beam, return on foot",proof["after"])
    lab.send("setblock 9 -60 8 minecraft:magma_block")
    time.sleep(.3)
    assert list(high) not in wire.read()["facts"]["walkCells"]
    do("move",{"at":list(high)},expect="rejected",reason="no_visible_path")
    assert wire.corrections==initial
    print("PASS unsafe floor remains inaccessible")


if __name__=="__main__":
    run_fixture(run)
