"""Validate extended Cortico skills and interpret only their own native output."""
from dataclasses import replace
import math
import re

from agent_mc_harness.body.numen import NPC_MEAL_FOODS
from agent_mc_harness.models import BodyAction

from gameplay import _stdout
from toolkit import MANIFEST

EXTENDED = "cortico_toolkit_action"
METHODS = MANIFEST["extended"]
REGISTRY_ID = re.compile(r"(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+")
TARGET = re.compile(r"[^\x00-\x1f\x7f]{1,64}")
PLAYER = re.compile(r"[A-Za-z0-9_]{1,16}")
MERCHANT_TYPES = {"villager", "wandering_trader", "minecraft:villager", "minecraft:wandering_trader"}
MERCHANT_ID = re.compile(r"(?:villager|wandering_trader)@[0-9a-f]+")
TRADE_HEADER = re.compile(r"QD_TRADE_PREVIEW ((?:villager|wandering_trader)@[0-9a-f]+) (\d+)")
EDIBLE_FORBIDDEN_FOR_USE = frozenset(NPC_MEAL_FOODS) | {
    "minecraft:golden_apple", "minecraft:enchanted_golden_apple", "minecraft:bread",
    "minecraft:apple", "minecraft:cooked_beef", "minecraft:cooked_porkchop",
    "minecraft:cooked_chicken", "minecraft:cooked_mutton", "minecraft:cooked_rabbit",
    "minecraft:cooked_salmon", "minecraft:cooked_cod", "minecraft:baked_potato",
    "minecraft:golden_carrot", "minecraft:carrot", "minecraft:melon_slice",
    "minecraft:sweet_berries", "minecraft:pumpkin_pie", "minecraft:cookie",
    "minecraft:beef", "minecraft:porkchop", "minecraft:chicken", "minecraft:mutton",
}
COORDINATE = 30_000_000
FUEL_TICKS = {
    "minecraft:coal": 1600, "minecraft:charcoal": 1600,
    "minecraft:coal_block": 16000,
    "minecraft:dried_kelp_block": 4000, "minecraft:blaze_rod": 2400,
}


def exact_id(value):
    if not isinstance(value, str) or not REGISTRY_ID.fullmatch(value):
        raise ValueError("provide an exact Minecraft registry ID")
    return value if ":" in value else "minecraft:" + value


def target(value, pattern=TARGET):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError("provide the exact player name or entity registry ID")
    return value


def amount(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"provide an integer from {low} through {high}")
    return value


def position(value):
    if not isinstance(value, list) or len(value) != 3:
        raise ValueError("provide at:[x,y,z] using absolute coordinates in this dimension")
    return dict(zip("xyz", (amount(v, -COORDINATE, COORDINATE) for v in value)))


def select(value, options):
    if not isinstance(value, str) or value not in options:
        raise ValueError(f"choose one of {', '.join(options)}")
    return value


def flag(step, field):
    value = step.get(field, False)
    if not isinstance(value, bool):
        raise ValueError(f"{field} must be a boolean")
    return value


def extended_action(step, request_id):
    skill = step["skill"]
    spec = METHODS.get(skill)
    if spec is None or set(step) - {"skill", *spec["fields"], *spec.get("internal", [])}:
        raise ValueError("Unsupported Numen skill or option. Use the forms advertised in numen_do.")
    args = {"operation": skill}
    if skill == "use" and isinstance(step.get("target"), str):
        selected = step["target"]
        if selected in MERCHANT_TYPES or MERCHANT_ID.fullmatch(selected):
            if set(step) != {"skill", "target"}:
                raise ValueError("For a merchant offer preview, give just the target. The hosted body cannot commit a trade.")
            return BodyAction(verb="native", name=EXTENDED,
                              args={"method": "trade", "arguments": {"operation": "preview", "target": selected}},
                              request_id=request_id)
    if spec["lua"] == "travel":
        if skill in ("goto_player", "follow"):
            args["name"] = target(step.get("name"), PLAYER)
            if skill == "follow":
                args["seconds"] = amount(step.get("seconds", 15), 1, 30)
        elif skill == "find":
            args["target"] = exact_id(step.get("target"))
            args["distance"] = amount(step.get("distance", 32), 1, 32)
            if "direction" in step:
                args["direction"] = select(step["direction"], ("north", "south", "east", "west"))
                stops = step.get("until", [])
                if not isinstance(stops, list) or len(stops) > 8:
                    raise ValueError("until requires up to eight exact block or entity IDs")
                args["until_targets"] = [exact_id(name) for name in stops]
            elif "until" in step:
                raise ValueError("find needs a direction to use until")
        elif skill == "flee":
            args["distance"] = amount(step.get("distance", 24), 2, 32)
        elif skill == "transit":
            args["at"] = position(step.get("at"))
    elif spec["lua"] == "inventory_actions":
        if skill in ("equip", "toss", "pickup") and "item" in step:
            args["item"] = exact_id(step["item"])
        if skill == "toss":
            args["item"] = exact_id(step.get("item"))
            args["count"] = amount(step.get("count", 1), 1, 64)
        elif skill == "equip":
            if "hand" in step:
                args["hand"] = select(step["hand"], ("main", "off"))
            if "slot" in step:
                if "item" in step or "hand" in step:
                    raise ValueError("use either a slot to remove or an item and hand")
                args["slot"] = select(step["slot"], ("head", "chest", "legs", "feet"))
        elif skill == "attack":
            args["target"] = target(step.get("target"))
            if step.get("mode", "auto") != "auto":
                raise ValueError("this native fight controller chooses the weapon in auto mode")
        elif skill == "lead":
            args["target"] = target(step.get("target"))
            args["off"] = flag(step,"off")
            if "to" in step:
                if args["off"] or step.get("keep") is not True:
                    raise ValueError("lead to a point with keep:true; release it as a separate observed step")
                args["to"] = position(step["to"])
                args["tolerance"] = amount(step.get("tolerance",3),2,5)
            elif "tolerance" in step or "keep" in step:
                raise ValueError("tolerance and keep are used with to")
        elif skill == "ride":
            args["off"] = flag(step, "off")
            if args["off"] and "target" in step:
                raise ValueError("use a mount target or off, not both")
            if not args["off"]:
                args["target"] = target(step.get("target"))
    elif spec["lua"] == "structure":
        args["dry_run"] = flag(step, "dryRun")
        cells = step.get("resolvedCells")
        if not isinstance(cells, list) or not 1 <= len(cells) <= 64:
            raise ValueError("supply a bounded plan of up to 64 cells")
        args["cells"] = [position(cell) for cell in cells]
        for axis in "xyz":
            if max(cell[axis] for cell in args["cells"]) - min(cell[axis] for cell in args["cells"]) > 16:
                raise ValueError("split plans that span more than sixteen blocks on an axis")
        if len({tuple(c.values()) for c in args["cells"]}) != len(cells):
            raise ValueError("construction cells must be unique")
        if "material" in step:
            args["material"] = exact_id(step["material"])
        if "blueprint" in step:
            materials = step.get("cellMaterials")
            if not isinstance(materials, list) or len(materials) != len(cells):
                raise ValueError("the registered blueprint has no matching materials")
            for cell, material in zip(args["cells"], materials):
                cell["material"] = exact_id(material)
            args["confirm"] = flag(step, "confirm")
            args["skip_conflicts"] = flag(step, "skipConflicts")
            if args["confirm"] and args["skip_conflicts"]:
                raise ValueError("choose confirm or skipConflicts, not both")
        elif skill == "build" and not args.get("material"):
            raise ValueError("build requires a material")
        if skill == "probe" and "where" in step:
            where = step["where"]
            if not isinstance(where, list) or len(where) > 8:
                raise ValueError("where requires up to eight exact block IDs")
            args["where"] = [exact_id(name) for name in where]
    elif spec["lua"] == "craft_grid":
        count = amount(step.get("count",1),1,64)
        grid = step.get("grid")
        if "item" in step or not isinstance(grid,list) or not 1<=len(grid)<=3 or any(
                not isinstance(row,list) or not 1<=len(row)<=3 for row in grid):
            raise ValueError("craft accepts one item or a 1 to 3 row crafting grid")
        args["grid"] = [[exact_id(cell) if cell is not None else False for cell in row] for row in grid]
        if not any(any(row) for row in args["grid"]):
            raise ValueError("the craft grid needs at least one ingredient")
        args["count"] = count
    elif spec["lua"] == "tunnel":
        args["at"] = position(step.get("at"))
        args["dry_run"] = flag(step,"dryRun")
        if "tool" in step and step["tool"] != "fastest":
            args["tool"] = exact_id(step["tool"])
        stops = step.get("until", [])
        if not isinstance(stops, list) or len(stops) > 8:
            raise ValueError("until requires up to eight exact block IDs")
        args["until_targets"] = [exact_id(name) for name in stops]
    elif spec["lua"] == "station":
        args["at"] = position(step.get("at"))
        if skill in ("smelt", "brew"):
            args["input"] = exact_id(step.get("input"))
            args["fuel"] = exact_id(step.get("fuel"))
            if skill == "smelt":
                if args["fuel"] not in FUEL_TICKS or args["fuel"] == args["input"]:
                    raise ValueError("use coal, charcoal, a coal block, dried kelp block or blaze rod as fuel")
                args["count"] = amount(step.get("count", 1), 1, 64)
                args["fuel_count"] = math.ceil(200 * args["count"] / FUEL_TICKS[args["fuel"]])
            else:
                if args["fuel"] != "minecraft:blaze_powder":
                    raise ValueError("brewing fuel is blaze_powder")
                args["bottle"] = exact_id(step.get("bottle"))
                if args["bottle"] not in ("minecraft:potion", "minecraft:splash_potion", "minecraft:lingering_potion"):
                    raise ValueError("use a filled potion, splash_potion or lingering_potion")
                args["count"] = amount(step.get("count", 3), 1, 3)
        else:
            args["item"] = exact_id(step.get("item"))
            if "with" in step:
                args["second"] = exact_id(step["with"])
            if skill == "enchant" and "index" in step:
                args["index"] = amount(step["index"], 1, 3)
            if skill == "anvil":
                mode = select(step.get("op"), ("rename","repair","combine"))
                if mode == "rename":
                    name = step.get("name")
                    if ("with" in step or not isinstance(name, str) or not 1 <= len(name) <= 35
                            or any(ord(c)<32 for c in name)):
                        raise ValueError("rename requires 1 to 35 printable characters and no second item")
                    args["rename"] = name
                elif "second" not in args or "name" in step:
                    raise ValueError("combine and repair require with: item and no name")
    elif spec["lua"] == "interaction":
        if "at" in step:
            args["at"] = position(step["at"])
        if "target" in step:
            args["target"] = target(step["target"])
        if "item" in step:
            item = exact_id(step["item"])
            if item in EDIBLE_FORBIDDEN_FOR_USE:
                raise ValueError("Consumable food cannot be eaten with use; call numen_nourish or skill 'eat' instead.")
            args["item"] = item
        args["times"] = amount(step.get("times", 1), 1, 4)
        if "text" in step:
            value = step["text"]
            if not isinstance(value, str):
                raise ValueError("provide sign text as a string")
            lines = value.split("\n")
            if (not 1 <= len(lines) <= 4 or any(len(line)>45 or any(ord(c)<32 for c in line) for line in lines)
                    or "at" not in args or "item" in step or "target" in step or "times" in step):
                raise ValueError("provide at and one to four sign lines; maximum 45 characters per line")
            args.update(lines=lines,back=flag(step, "back"))
        elif "back" in step or not any(key in args for key in ("item", "at", "target")) or ("at" in args and "target" in args):
            raise ValueError("choose an item, target, or block; at and target are mutually exclusive")
    return BodyAction(verb="native",name=EXTENDED,
                      args={"method": spec["lua"], "arguments": args},request_id=request_id)


def trade_preview(lines):
    headers = [m.groups() for line in lines if (m := TRADE_HEADER.fullmatch(line))]
    rows = [line.split()[1:] for line in lines if line.startswith("QD_TRADE_OFFER ")]
    if len(headers) != 1 or int(headers[0][1]) != len(rows) or len(rows) > 32:
        return None
    offers = []
    for index, row in enumerate(rows, 1):
        if len(row) not in (8, 10) or row[0] != str(index) or row[3] not in ("0", "1"):
            return None
        if not row[1].isdigit() or not row[2].isdigit() or int(row[2]) < 1 or int(row[1]) > int(row[2]):
            return None
        stacks = []
        for identifier, count in zip(row[4::2], row[5::2]):
            if ":" not in identifier or not REGISTRY_ID.fullmatch(identifier) or not count.isdigit() or int(count) < 1:
                return None
            stacks.append({"itemId": identifier, "count": int(count)})
        offers.append({"index": index, "used": int(row[1]), "max": int(row[2]), "locked": row[3] == "1",
                       "output": stacks[0], "costs": stacks[1:]})
    return {"entityId": headers[0][0], "offers": offers, "effectsApplied": False}


# A hosted Lua job can yield at fight.attack. In that case the task event,
# not the suspended Lua tail, is the final result. This is the literal single
# target tally from AttackCompanionTask, never a substring of chat or stdout.
DEFEATED_ONE = ("defeated 1/1 requested entities; what they dropped lies on the ground: "
                "`numen_hosted.work.collect()` picks it up")
COMBAT_FINISHED = "Native combat reported the selected target defeated."


def combat_task_evidence(task):
    return dict(nativeStatus="completed", toolkitOutcome="completed", targetDefeated=True,
                proof="native_single_target_finish", executionId=task, effectsPossible=True)


def measured_combat_task(port, action, raw):
    """Accept only a terminal for this generated attack in the live task window.

    Closed windows require the paired stop/lease proof, never a reissued call.
    Do not infer looting, quest progress, a particular last hit or a room clear.
    """
    if (raw.status != "completed" or raw.text != DEFEATED_ONE or not raw.execution_id
            or not re.fullmatch(r"t[0-9]+", raw.execution_id) or action.name != EXTENDED):
        return None
    import hashlib
    import json
    import sqlite3
    from fenced_walk import lease
    from toolkit import program
    try:
        args = action.args["arguments"]
        rid = action.request_id
        if (not lease(port) or not rid or port.body != port.cfg["bodyId"] or port.body != port.ledger.body
                or action != extended_action({"skill":"attack", "target":args["target"]}, rid)
                or port.action_journal.action(port.body, rid) != action):
            return None
        code = program("inventory_actions", args)
        signature = hashlib.sha256(json.dumps(["lua", {"code":code}], sort_keys=True).encode()).hexdigest()
        window = port.task_connection
        if (not window or raw.data != {"connection":window, "fingerprint":signature}
                or port.ledger.get(rid, window) != dict(status="completed", text=DEFEATED_ONE,
                                                       execution_id=raw.execution_id, data=raw.data)):
            return None
        db = port.ledger.db
        if (db.execute("SELECT COUNT(*) FROM calls WHERE body=? AND epoch=? AND task=?",
                       (port.body,window,raw.execution_id)).fetchone()[0] != 1
                or db.execute("SELECT 1 FROM early_task_finishes WHERE request=?", (rid,)).fetchone()):
            return None
        return replace(raw, text=COMBAT_FINISHED, data=combat_task_evidence(raw.execution_id))
    except (AttributeError, KeyError, TypeError, ValueError, RuntimeError, sqlite3.Error):
        return None


def measured_extended(raw, method=None):
    if raw.status != "completed":
        if raw.status in ("failed","rejected","cancelled"):
            return replace(raw,data={**(raw.data or {}),"effectsPossible":True})
        return raw
    lines = _stdout(raw.text)
    markers = [tuple(line.partition(" ")[::2]) for line in lines
               if line.startswith(("QD_TOOLKIT_OK ", "QD_TOOLKIT_BLOCKED ", "QD_TOOLKIT_PARTIAL "))]
    if len(markers) != 1:
        return replace(raw, status="unknown",text="Native outcome unverified. Query the original request before making changes.")
    marker, message = markers[0]
    state = {"QD_TOOLKIT_OK": "completed","QD_TOOLKIT_BLOCKED": "rejected","QD_TOOLKIT_PARTIAL": "failed"}[marker]
    detail = raw.text.partition("stdout:\n")[0][:1900]
    evidence = {"toolkitOutcome": state, "nativeDetails": detail, "effectsPossible": marker == "QD_TOOLKIT_PARTIAL"}
    if method == "trade" and state == "completed":
        offers = trade_preview(lines)
        if offers is None:
            return replace(raw, status="unknown", text="The merchant offer list could not be verified. Check the original receipt.")
        evidence.pop("nativeDetails")
        evidence.update(offers)
    return replace(raw,status=state,text=message,data=evidence)
