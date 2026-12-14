"""Offline handoff checks. Pass --quest for a PyYAML-based sample graph check."""
from __future__ import annotations

import argparse
import csv
import itertools
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify_bundle():
    docs = [ROOT / "README.md", ROOT / "ACCEPTANCE.md", ROOT / "examples/quest/README.md",
            *sorted((ROOT / "docs").glob("*.md"))]
    for doc in docs:
        for link in re.findall(r"\]\(([^)]+)\)", doc.read_text("utf-8")):
            if link.startswith(("https://", "#")):
                continue
            require((doc.parent / link.split("#")[0]).exists(), f"{doc.name}: {link}")
    with (ROOT / "docs/releases.csv").open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    hashes = {r["文件 SHA-256"] for r in rows}
    require(len(hashes) == len(rows) == 23, "expected 23 distinct release files")
    require(all(re.fullmatch("[a-f0-9]{64}", h) for h in hashes), "invalid digest")
    require(all(r["发布页"].startswith("https://") for r in rows), "invalid release URL")
    print(f"OK: {len(docs)} documents, {len(rows)} recorded hashes (format only)", flush=True)
    # Start a fresh interpreter so that the demo's assert statements always run.
    subprocess.run([sys.executable, "-I", "-B", str(ROOT / "examples/abilities/decision_demo.py")],
                   check=True)


def verify_quest():
    import yaml

    class StrictLoader(yaml.SafeLoader):
        def construct_mapping(self, node, deep=False):
            result = super().construct_mapping(node, deep=deep)
            require(len(result) == len(node.value), f"duplicate YAML key at {node.start_mark}")
            return result

    def read_yaml(path):
        return yaml.load((ROOT / path).read_text("utf-8"), Loader=StrictLoader)

    read_yaml("examples/abilities/magic-spells.yml")
    read_yaml("examples/abilities/mythic-skills.yml")
    cfg = read_yaml("examples/quest/QuestPackages/qidenglamp/lamp.yml")
    conv = cfg["conversations"]["nightlog"]
    npc, player = conv["NPC_options"], conv["player_options"]
    cond, actions = cfg["conditions"], cfg["actions"]
    require(cfg["actions"]["startlamp"] == "conversation nightlog", "unexpected entry")
    endings = {"end_together": "sharedend", "end_posted": "postend", "end_steward": "signend"}
    routes = {"route_tea", "route_pier"}
    proof = {"heard_tea", "heard_pier"}
    visits, choices, outcomes = set(), set(), set()

    def split(line):
        return [x.strip() for x in line.split(",") if x.strip()]

    def allows(node, tags, items):
        for name in split(node.get("conditions", "")):
            kind, key = cond[name.lstrip("!")].split()
            if kind == "tag":
                ok = key in tags
            else:
                require(kind == "item" and key.endswith(":1"), f"unhandled condition {key}")
                ok = key[:-2] in items
            if ok == name.startswith("!"):
                return False
        return True

    def first(pointers, tags, items):
        for option in split(pointers):
            if allows(npc[option], tags, items):
                return option
        raise ValueError(f"dead end at {pointers!r}, {tags}, {items}")

    for bits in itertools.product([False, True], repeat=3):
        items = {name for name, present in zip(("bread", "line", "sheet"), bits) if present}
        todo = [(first(conv["first"], frozenset(), items), frozenset())]
        seen = set()
        while todo:
            name, tags = todo.pop()
            if (name, tags) in seen:
                continue
            seen.add((name, tags))
            visits.add(name)
            end = set(endings).intersection(tags)
            if end:
                require(len(end) == 1 and len(tags & routes) == 1, "non-exclusive state")
                key = next(iter(end))
                require(name == endings[key] == first(conv["first"], tags, items), "unstable ending")
                require("returned" in tags, "ending before rescue")
                if key == "end_together":
                    require(proof <= tags and "sheet" in items, "hidden ending bypass")
                outcomes.add((next(iter(tags & routes)), key))
                continue
            if name == "pause":
                continue
            valid = [k for k in split(npc[name]["pointers"]) if allows(player[k], tags, items)]
            require(valid, f"no selectable option at {name}")
            for k in valid:
                choices.add(k)
                new = set(tags)
                for a in split(player[k].get("actions", "")):
                    action = actions[a].split()
                    require(len(action) == 3 and action[:2] == ["tag", "add"], f"unsupported {a}")
                    new.add(action[2])
                todo.append((first(player[k]["pointers"], new, items), frozenset(new)))
    require(visits == set(npc) and choices == set(player), "unreachable dialogue")
    require(outcomes == set(itertools.product(routes, endings)), "missing route or ending")
    print(f"OK: {len(visits)} scenes, {len(choices)} choices, 8 inventory sets, {len(outcomes)} routes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quest", action="store_true", help="check the story graph (requires PyYAML 6)")
    args = parser.parse_args()
    verify_bundle()
    if args.quest:
        verify_quest()
