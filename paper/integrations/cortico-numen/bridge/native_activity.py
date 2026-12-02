"""Evidence from native chest and fishing operations in the skill adapter."""
from dataclasses import replace
import re

from gameplay import _stdout

TRANSFER = "cortico_skill_transfer"
FISH = "cortico_skill_fish"
COLLECT = "cortico_skill_collect"
BUILD = "cortico_skill_build"
BLOCKED = "QD_SKILL_BLOCKED "
CHEST_RESULT = re.compile(r"QD_SKILL_TRANSFER (\d+) (\d+) (\d+)")
CHEST_MOVEMENT = re.compile(r"QD_SKILL_TRANSFER_AT (-?\d+) (-?\d+) (-?\d+) ([1-9]\d*)")
COLLECT_RESULT = re.compile(r"QD_SKILL_COLLECT (\d+) (\d+)")
COLLECT_ITEM = re.compile(r"QD_SKILL_COLLECT_ITEM ([a-z0-9_.-]+:[a-z0-9_./-]+) (\d+)")
FISH_RESULT = re.compile(r"QD_SKILL_FISH ([a-z0-9_.-]+:[a-z0-9_./-]+) (\d+)")


def measured_activity(action, raw):
    if raw.status != "completed":
        if action.name == TRANSFER and raw.status in {"failed", "cancelled"}:
            return replace(raw, data={**(raw.data or {}), "effectsPossible": True})
        return raw
    lines = _stdout(raw.text)
    blocked = [line.removeprefix(BLOCKED) for line in lines if line.startswith(BLOCKED)]
    if blocked:
        if not any(line.startswith("QD_SKILL_TRANSFER_") for line in lines):
            return replace(raw, status="rejected", text=blocked[0], data={"effectsApplied": False})
    if action.name == TRANSFER:
        samples = [tuple(map(int, m.groups())) for line in lines if (m := CHEST_RESULT.fullmatch(line))]
        containers = [{"at": list(map(int, m.groups()[:3])), "moved": int(m[4])}
                      for line in lines if (m := CHEST_MOVEMENT.fullmatch(line))]
        explicit = [action.args[k] for k in "xyz"] if "x" in action.args else None
        if len(samples) == 1 and not blocked and "QD_SKILL_TRANSFER_UNVERIFIED" not in lines and len(set(samples[0])) == 1:
            moved = samples[0][0]
            requested = action.args["count"]
            marked = [tuple(row["at"]) for row in containers]
            if 0 <= moved <= requested and (containers or explicit is not None) and (
                not containers or (sum(row["moved"] for row in containers) == moved
                                   and len(marked) == len(set(marked)) <= 3
                                   and (explicit is None or marked == [tuple(explicit)]))
            ):
                data = {"itemId": action.args["item"], "moved": moved, "requested": requested,
                        "operation": action.args["operation"], "containers": containers,
                        "goalStatus": "complete" if moved == requested else "partial"}
                if explicit is not None:
                    data["at"] = explicit
                return replace(raw, status="completed" if moved == requested else "failed",
                               text=f"Verified transfer of {moved}/{requested} between containers and inventory.", data=data)
        if containers:
            return replace(raw, status="unknown", text="Final transfer unverified. Query this original step; do not repeat it.",
                           data={"containers": containers, "effectsPossible": True})
    elif action.name == BUILD:
        spent = [int(m[1]) for line in lines if (m := re.fullmatch(r"QD_SKILL_BUILD ([01])", line))]
        if len(spent) == 1:
            material = action.args["material"]
            data = {"blockId": material, "at": [action.args[key] for key in "xyz"], "placed": spent[0]}
            text = "Placed one block with a real click and consumed one item." if spent[0] else "The requested block is already present."
            return replace(raw, text=text, data=data)
    elif action.name == COLLECT:
        digs = [tuple(map(int,m.groups())) for line in lines if (m := COLLECT_RESULT.fullmatch(line))]
        drops = [{"itemId": m[1], "count": int(m[2])} for line in lines if (m := COLLECT_ITEM.fullmatch(line))]
        if len(digs) == 1 and digs[0][0] <= action.args["count"]:
            dug, kinds = digs[0]
            data = {"dug": dug, "blockId": action.args["block"], "drops": drops, "requested": action.args["count"]}
            if dug == action.args["count"] and kinds > 0 and len(drops) == kinds:
                return replace(raw, text=f"Verified {dug} blocks mined and the drops in inventory.", data=data)
            if dug == 0:
                return replace(raw, status="failed", text="No blocks were mined.", data=data)
            return replace(raw, status="unknown", text="Mining was partial or not all drops could be verified.", data=data)
    else:
        catches = [{"itemId": m[1], "count": int(m[2])} for line in lines if (m := FISH_RESULT.fullmatch(line))]
        if catches:
            return replace(raw, text="Native fishing completed and the catch is in inventory.", data={"catch": catches})
    return replace(raw, status="unknown", text="Effect not verified. Query this original step; do not repeat it.")
