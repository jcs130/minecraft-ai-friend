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
    assert actions == [("join","success"),("leave","success"),("join","success"),("join","denied")]
    print("PASS",data["profile"],"enemies",enemies,"reward +4,+2,+1","lead",site)


if __name__=="__main__":
    for path in sys.argv[1:]:
        check(json.loads(Path(path).read_text(encoding="utf8")))
