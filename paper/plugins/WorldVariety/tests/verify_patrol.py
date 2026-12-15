"""Validate the captured results from a loopback patrol playtest."""
from collections import Counter
import json
from pathlib import Path
import sys

PROFILES = {
    "qd_pillager_patrol": ({"pillager":3, "vindicator":1}, "illager_camp"),
    "qd_undead_patrol": ({"zombie":3, "skeleton":2}, "undead_crypt"),
}


def check(data):
    enemies, site = PROFILES[data["profile"]]
    assert Counter(data["seen"].values()) == enemies
    assert data["hits"] > 0
    assert [end-start for start,end in zip(data["before"],data["after"])] == [4,2,1]
    events = [json.loads(s.removeprefix("MC_WORLD ")) for s in data["evidence"] if s.startswith("MC_WORLD ")]
    outcomes = [e for e in events if e["type"]=="encounter_end"]
    assert len(outcomes)==1
    end = outcomes[0]
    assert end["status"]=="cleared" and end["rewarded"] and end["id"]==data["id"]
    assert not end["countsAsDungeonCompletion"] and not end["requiredForDungeon"]
    assert [v["infoCommand"] for v in end["optionalDungeons"]] == [f"/mycli dungeon info {site} --json"]
    statuses = [e for e in events if e["type"]=="encounters"]
    assert statuses[0]["encounters"]==[] and statuses[-1]["encounters"]==[]
    assert len(statuses[0]["optionalDungeons"])==2
    active = next(e for e in statuses if e["encounters"])
    location = active["encounters"][0]
    assert location["worldKey"]=="minecraft:overworld" and location["id"]==data["id"]
    assert active["optionalDungeons"]==end["optionalDungeons"]
    actions = [(e["action"], e["status"]) for e in events if e["type"]=="encounter_result"]
    if "navigation" in location:
        assert not location["canJoin"] and location["joinReason"]=="outside_join_radius"
        assert active["nextAction"]=="approach" and "nextCommand" not in active
        nav=location["navigation"]
        assert nav["sameWorld"] and nav["horizontalBlocks"]>96 and nav["bearing"] and nav["step"]=="approach"
        assert not location["joined"] and not location["eligibleIfClearedNow"]
        if "publicStop" in nav:
            option=nav["publicStop"]
            assert option["command"]=="/mycli goto "+option["id"] and option["optional"]
            assert option["horizontalBlocks"]+96<nav["horizontalBlocks"]
        assert any(v.get("nextCommand")=="/mycli world events join "+data["id"] for v in statuses)
        replies=[(e["action"],e["status"],e.get("reason"),e.get("joined")) for e in events if e["type"]=="encounter_result"]
        assert replies==[("join","denied","outside_join_radius",False),("join","denied","encounter_changed",False),
                         ("join","success",None,True),("join","denied","already_joined",True),("leave","success",None,False),
                         ("join","success",None,True),("join","denied","no_encounter",None)],replies
        assert all(e["id"]==data["id"] for e in events if e["type"]=="encounter_result" and e.get("reason")!="no_encounter")
    else:
        assert actions == [("join","success"),("leave","success"),("join","success"),("join","denied")]
    print("PASS",data["profile"],"enemies",enemies,"reward +4,+2,+1","lead",site)


if __name__=="__main__":
    for path in sys.argv[1:]:
        check(json.loads(Path(path).read_text(encoding="utf8")))
