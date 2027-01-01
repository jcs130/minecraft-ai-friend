"""Execute a submitted Cortico skill list through the original Numen body and journal."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from datetime import datetime, timezone
from uuid import UUID, uuid4
import hashlib
import json
import math
import re

from agent_mc_harness.models import ActionReceipt, BodyAction, NativeAction
from agent_mc_harness.body.adventure import SURVEY
from workshop import ClickBackoff, read_survey, diagnose
from agent_mc_harness.body.base import ArgumentError, xyz
from agent_mc_harness.body.numen import LUA_DIALECTS, NPC_MEAL_FOODS, lua_num, measured_meal
from container_view import CONTAINER, CONTAINER_SCHEMA, measured_container, validate_container
from native_activity import BUILD, COLLECT, FISH, TRANSFER, measured_activity
from toolkit import MANIFEST, at, program
from trade_view import TRADE, TRADE_SCHEMA, measured_trade, validate_trade
from extended_skills import EXTENDED, METHODS as EXTENDED_METHODS, extended_action, measured_extended
from gameplay import CraftingNumenBody, _craft_code, _craft_parameters, _craft_receipt, _records, _stdout
from goal_attempts import GoalAttempts, sequence_goal
from ladder_survey import LADDER_SURVEY_LUA, ladder_result, ladder_walk_code

SEQUENCE = "cortico_skill_sequence"
DIRECT_WALK = "cortico_direct_walk"
EAT = "cortico_skill_eat"
HAND = "cortico_skill_hand"
USE = "cortico_skill_use"
CRAFT = "cortico_skill_craft"
NATIVE_SKILLS = (HAND, EAT, USE, CRAFT, CONTAINER, TRADE, TRANSFER, FISH, COLLECT, BUILD, EXTENDED)
FORMS = {
    "goto": {"skill", "at", "dimension", "radius", "walkOnly", "room", "viaLadder"},
    "equip": {"skill", "item", "hand"},
    "eat": {"skill", "item"},
    "craft": {"skill", "item", "count", "useNearbyTable"},
    "use": {"skill", "at"},
    "chat": {"skill", "text"},
    "stow": {"skill", "at", "item", "count"},
    "take": {"skill", "at", "item", "count"},
    "fish": {"skill"},
    "collect": {"skill", "block", "count", "mature"},
    "build": {"skill", "material", "anchors"},
}
SOLID_BUILD_MATERIALS = {
    "minecraft:cobblestone", "minecraft:stone", "minecraft:stone_bricks",
    "minecraft:oak_planks", "minecraft:spruce_planks", "minecraft:birch_planks",
    "minecraft:jungle_planks", "minecraft:acacia_planks", "minecraft:dark_oak_planks",
    "minecraft:mangrove_planks", "minecraft:cherry_planks", "minecraft:bricks",
}
ID = re.compile(r"[a-z0-9_.-]+(?::[a-z0-9_./-]+)?")
USE_RESULT = re.compile(r"QD_SKILL_USE (door open|door closed|crafting_table opened|native_interaction)")
HAND_RESULT = re.compile(r"QD_SKILL_HAND (main|off) ([a-z0-9_.:/-]+)")
RELATIVE_GOTO_COORDINATE = re.compile(r"~(?:[+-]?[0-9]{1,8})?")
NATIVE_NO_PATH = re.compile(
    r"(?:(?:The script stopped at line [0-9]+ after [0-9]+ calls?: )?numen(?:_hosted)?\.move\.walk(?:_only)?: )?"
    r"no_path(?:\Z|; | — )"
)
# MoveToCompanionTask emits the bare NavText.OutOfBudget diagnostic on a late
# task finish. Unlike the Lua rejection it has no no_path code. Match the
# native header only, never prose in stdout or a player's description.
NATIVE_WALK_BUDGET = re.compile(
    r"blocked: got within [0-9]+\.[0-9] blocks of (?P<target>-?[0-9]+,-?[0-9]+,-?[0-9]+) "
    r"\(now on the ground at y=(?P<feet>-?[0-9]+)\)\. found no path to target "
    r"\(from -?[0-9]+, (?P=feet), -?[0-9]+ toward (?P<toward>-?[0-9]+, -?[0-9]+, -?[0-9]+), "
    r"about [0-9]+ blocks away; the search used up its budget before finding one, so this is not proof there is none; "
)
WORLD_COORDINATE_LIMIT = 30_000_000
STEP_POLLS = (0.6,) * 12
# Match the hosted port's probe interval while it still owns a live walk.
WALK_POLLS = (2.0,) * 12


def hosted_walk_pending(action, receipt):
    data = receipt.data
    return (action.verb == "move" and receipt.status == "accepted" and not receipt.terminal
            and isinstance(data, dict) and data.get("reason") == "walk_in_progress"
            and data.get("originalRequestId") == action.request_id and data.get("targetReached") is False)


def item_id(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError("use the exact item registry ID")
    return value if ":" in value else "minecraft:" + value


def dimension_id(value):
    value = value.strip()
    return value if ":" in value else "minecraft:" + value


def observation_scope(port, snapshot):
    """Bind the v1 hosted_body facts to the lease that sampled this position."""
    raw = snapshot.raw
    facts = raw.get("facts") if isinstance(raw, dict) else None
    cfg = port.cfg
    if (not isinstance(facts, dict) or facts.get("protocol") != "qiandengji-hosted-body/v1"
            or facts.get("bodyKind") != "numen" or facts.get("roleUuid") != cfg["bodyId"]
            or facts.get("name") != cfg["name"] or facts.get("serverId") != cfg["serverId"]
            or facts.get("mode") != "harness" or facts.get("ready") is not True or facts.get("fenced") is not True
            or type(facts.get("epoch")) is not int or facts["epoch"] != port.owned_epoch or port.epoch < 1
            or port.owned_epoch != port.epoch or port.lease_mode != "harness" or port.body != cfg["bodyId"]
            or not port.boot or not port.attached or port.closing or port.lost or port.transport_recovering):
        raise ValueError("unverified_body_observation")
    # Only hosted_body v1's legacy dimension is level().dimension().location().
    # A typed source or an explicit null must never fall back to a dimension type.
    key = facts.get("worldKey", facts.get("dimension") if "dimensionType" not in facts else None)
    world_uuid, instance = facts.get("worldUuid"), facts.get("instanceId")
    if (not isinstance(key, str) or len(key) > 256 or not re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", key)
            or key != snapshot.dimension or facts.get("dimension") != snapshot.dimension
            or not snapshot.position or facts.get("position") != [snapshot.position.get(a) for a in "xyz"]
            or (world_uuid is not None and (not isinstance(world_uuid, str)
                or not re.fullmatch(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}", world_uuid)))
            or (instance is not None and (not isinstance(instance, str)
                or not re.fullmatch(r"[a-zA-Z0-9_.:/-]{1,128}", instance)))):
        raise ValueError("unverified_world_key")
    # Same digest as numenCorePort. Never expose the raw boot fence.
    generation = lease_digest(cfg, port.boot, port.epoch)
    return dict(worldKey=key, worldUuid=world_uuid.lower() if world_uuid else None, instanceId=instance,
                generation=generation)


def lease_digest(cfg, boot, epoch):
    lease = dict(boot=boot, epoch=epoch, serverId=cfg["serverId"], bodyId=cfg["bodyId"])
    return hashlib.sha256(json.dumps(lease, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def goto_coordinate_valid(value):
    if type(value) is int:
        return abs(value) <= WORLD_COORDINATE_LIMIT
    return (isinstance(value, str) and RELATIVE_GOTO_COORDINATE.fullmatch(value)
            and abs(int(value[1:] or "0")) <= WORLD_COORDINATE_LIMIT)


def resolve_goto(action, position):
    """Resolve a relative member once before journalling the child move."""
    resolved = dict(action.args)
    for axis in "xyz":
        component = action.args[axis]
        if isinstance(component, str):
            origin = (position or {}).get(axis)
            if origin is None or not math.isfinite(origin):
                raise ValueError("relative_goto_origin_unavailable")
            target = math.floor(origin) + int(component[1:] or "0")
            if abs(target) > WORLD_COORDINATE_LIMIT:
                raise ValueError("relative_goto_target_out_of_range")
            resolved[axis] = target
    return action.model_copy(update={"args": resolved})


def goto_arrived(action, snapshot, expected_dimension):
    if not snapshot.position or not expected_dimension or expected_dimension != snapshot.dimension:
        return False
    pose = [snapshot.position.get(axis, math.inf) for axis in "xyz"]
    if not all(math.isfinite(value) for value in pose):
        return False
    target = [action.args[axis] for axis in "xyz"]
    if "viaLadder" in action.args:
        return (snapshot.life_state == "alive" and action.args["dimension"] == snapshot.dimension
                and [math.floor(v) for v in pose] == target)
    radius = action.args.get("radius")
    if radius is not None:
        return sum((math.floor(value) - at) ** 2 for value, at in zip(pose, target)) <= radius ** 2
    return all(abs(value - at) <= 1.5 for value, at in zip(pose, target))


def goto_scene(snapshot):
    if snapshot.life_state != "alive" or not snapshot.dimension or not snapshot.position:
        return None
    pose = [snapshot.position.get(axis, math.inf) for axis in "xyz"]
    if not all(math.isfinite(value) for value in pose):
        return None
    return {"dimension": snapshot.dimension, "block": [math.floor(value) for value in pose]}


def missed_waypoint(action, receipt, start, observed, world):
    """An observed miss of a finished walk is a failed goal. Never infer it from silence."""
    return (action.verb == "move" and not action.name and receipt.verb == "move"
            and action.request_id == receipt.request_id and receipt.terminal and receipt.status == "completed"
            and action.args.get("walkOnly") is True and set(action.args) == {"x", "y", "z", "walkOnly"}
            and bool(world) and observed.dimension == world and start <= observed.sampled_at <= datetime.now(timezone.utc)
            and goto_scene(observed) is not None and not goto_arrived(action, observed, world))


def is_no_path(action, receipt):
    if (action.verb != "move" or receipt.verb != "move" or action.request_id != receipt.request_id
            or not receipt.terminal or receipt.status not in ("failed", "rejected")):
        return False
    if isinstance(receipt.data, dict) and (receipt.data.get("originalRequestId", action.request_id) != action.request_id
                                           or receipt.data.get("targetReached") is True):
        return False
    if NATIVE_NO_PATH.match(receipt.text):
        return True
    match = NATIVE_WALK_BUDGET.match(receipt.text) if receipt.status == "failed" else None
    if not match:
        return False
    target = [str(action.args.get(axis)) for axis in "xyz"]
    return match["target"] == ",".join(target) and match["toward"] == ", ".join(target)


def remember_no_path(steps, action, receipt, outcome):
    # Legacy receipts can be reconciled, but cannot establish the old path's origin.
    origin = outcome.get("origin_scene")
    if (len(steps) == 1 and steps[0].get("skill") == "goto" and outcome.get("skill") == "goto"
            and outcome.get("request_id") == action.request_id and outcome.get("target") == action.args
            and isinstance(origin, dict) and origin.get("dimension") == outcome.get("dimension")
            and is_no_path(action, receipt)):
        outcome["no_path_scene"] = origin


def goto_room_valid(room):
    if not isinstance(room, dict) or set(room) != {"site", "runId", "stage"}:
        return False
    if (not isinstance(room["site"], str) or not re.fullmatch(r"[a-z0-9_]{1,32}", room["site"])
            or type(room["stage"]) is not int or room["stage"] < 1 or not isinstance(room["runId"], str)):
        return False
    try:
        return str(UUID(room["runId"])) == room["runId"]
    except ValueError:
        return False


def goto_check_room(raw, room, require_inside=False):
    if raw.status != "completed":
        return False
    for row in _records(_stdout(raw.text), "MC_SITE_DUNGEON_STATE"):
        if (row.get("id") == room["site"] and row.get("run") == room["runId"]
                and row.get("stage") == room["stage"] and row.get("participant") is True
                and row.get("active") is True and row.get("paused") is False
                and row.get("phase") in {"moving", "fighting"}
                and (not require_inside or row.get("insideCombatArea") is True)):
            return True
    return False


def validate_column(args):
    world = args.get("dimension")
    if (set(args) != {"x", "z", "column", "dimension"} or args.get("column") is not True
            or not isinstance(world, str) or len(world) > 128
            or not re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", world)
            or any(type(args[k]) is not int or abs(args[k]) > WORLD_COORDINATE_LIMIT for k in "xz")):
        raise ArgumentError("Column walk requires only integer x,z, column:true and your current dimension ID.")


def bounded_goto_code(args, *, direct=False, legacy=False):
    if "column" in args:
        if not direct or legacy:
            raise ArgumentError("Use numen_move for a horizontal reference point.")
        validate_column(args)
        # Check the dimension and bounds at execution, inside this same Lua request.
        # Where.Column has no Y. Its two-block horizontal radius cannot verify entry.
        return (
            f"local dest={{x={args['x']},z={args['z']}}}; local me=numen_hosted.status.self(); "
            f"if me.dimension~='{args['dimension']}' then "
            "raise('bad_argument','column_dimension_changed: read your current dimension',nil) end; "
            "if math.max(math.abs(me.pos.x-dest.x),math.abs(me.pos.z-dest.z))>64 then "
            "raise('bad_argument','walk_waypoint_required: pick a nearer horizontal waypoint',nil) end; "
            "return numen_hosted.move.walk_only(dest, 2)"
        )
    if "viaLadder" in args:
        if direct or legacy:
            raise ValueError("Use the surveyed ladder step with goto.")
        return ladder_walk_code(args)
    if not direct and not all(type(args.get(axis)) is int and abs(args[axis]) <= WORLD_COORDINATE_LIMIT for axis in "xyz"):
        raise ValueError("bounded goto requires resolved integer coordinates")
    if "radius" in args and (type(args["radius"]) is not int or not 1 <= args["radius"] <= 4):
        raise ValueError("goto radius must be an integer from 1 to 4")
    if "walkOnly" in args and type(args["walkOnly"]) is not bool:
        raise ValueError("goto walkOnly must be true or false")
    coordinates = dict(zip("xyz", map(lua_num, xyz(args))))
    method = "walk_only" if direct or args.get("walkOnly") else "walk"
    radius = f", {args['radius']}" if "radius" in args else ""
    nearby_landing = (
        "if dest.y==math.floor(here.y)+1 and math.floor(dest.x)==math.floor(here.x) "
        "and math.floor(dest.z)==math.floor(here.z) then "
        "local at={x=math.floor(dest.x),y=dest.y,z=math.floor(dest.z)}; "
        "local feet=numen_hosted.scan.block(at); at.y=at.y-1; local support=numen_hosted.scan.block(at); "
        "local no_floor=feet and (feet.is_air==true or "
        "(type(feet.name)=='string' and feet.name:match('^minecraft:[a-z_]+_button$'))); "
        "if no_floor and support and support.is_air==true then "
        "raise('bad_argument','walk_waypoint_required: the cell directly above you has no standing surface; "
        "choose a reachable stair, ladder or dry supported waypoint',nil) end end; "
    ) if direct else ""
    # An unsupported rung isn't a waypoint. Bound the extra read to the local
    # neighbourhood. An ordinary planar move does not need any extra samples.
    shaft_check = "" if legacy else (
        "if math.abs(math.floor(here.y)-math.floor(dest.y))>=3 and "
        "math.max(math.abs(here.x-dest.x),math.abs(here.z-dest.z))<=12 then "
        "local rung=numen_hosted.scan.block({x=math.floor(dest.x),y=math.floor(dest.y),z=math.floor(dest.z)}); "
        "if rung and rung.name=='minecraft:ladder' then "
        "raise('bad_argument','walk_waypoint_required: ladder rung is not a landing. Use numen_survey ladders and a supported exit.',nil) end end; "
    )
    return (
        f"local dest={{x={coordinates['x']},y={coordinates['y']},z={coordinates['z']}}}; local here=numen_hosted.status.self().pos; "
        "if math.max(math.abs(here.x-dest.x),math.abs(here.z-dest.z))>64 or math.abs(here.y-dest.y)>24 then "
        "raise('bad_argument','walk_waypoint_required: pick a visible nearby waypoint',nil) end; "
        f"{nearby_landing}{shaft_check}return numen_hosted.move.{method}(dest{radius})"
    )


def compile_step(step, request_id):
    skill = step.get("skill") if isinstance(step, dict) else None
    if skill == "craft" and "grid" in step and "useNearbyTable" in step:
        raise ValueError("craft useNearbyTable needs an exact recipe ID, not a manual grid")
    if isinstance(skill, str) and skill in EXTENDED_METHODS:
        use_extended = (
            skill not in FORMS
            or skill == "craft" and "grid" in step
            or skill == "build" and "resolvedCells" in step
            or skill == "equip" and ("item" not in step or "slot" in step
                                     or "hand" not in step and isinstance(step.get("item"), str)
                                     and step["item"].endswith(("_helmet", "_chestplate", "_leggings", "_boots", "elytra", "shield")))
            or skill == "use" and bool(set(step) - FORMS["use"])
        )
        if use_extended:
            return extended_action(step, request_id)
    if not isinstance(skill, str) or skill not in FORMS or set(step) - FORMS[skill]:
        raise ValueError("Unsupported Numen skill or option. Use the forms advertised in numen_do.")
    if skill == "goto":
        coordinates = step.get("at")
        if not isinstance(coordinates, list) or len(coordinates) != 3 or not all(map(goto_coordinate_valid, coordinates)):
            raise ValueError("goto requires three bounded integer or relative coordinates (~, ~3, ~-3)")
        if "dimension" in step and (not isinstance(step["dimension"], str) or not step["dimension"].strip()):
            raise ValueError("goto dimension requires a dimension ID")
        radius = step.get("radius")
        if "radius" in step and (type(radius) is not int or not 1 <= radius <= 4):
            raise ValueError("goto radius must be an integer from 1 to 4")
        if "walkOnly" in step and type(step["walkOnly"]) is not bool:
            raise ValueError("goto walkOnly must be true or false")
        if "room" in step and (not goto_room_valid(step["room"]) or step.get("walkOnly") is not True
                               or not step.get("dimension")):
            raise ValueError("room goto requires site, current runId, stage, dimension and walkOnly:true")
        args = {**dict(zip("xyz", coordinates)),
                **{key: step[key] for key in ("radius", "walkOnly", "room") if key in step}}
        if "viaLadder" in step:
            args.update(viaLadder=step["viaLadder"], dimension=step.get("dimension"))
            ladder_walk_code(args)
        return BodyAction(verb="move", args=args, request_id=request_id)
    if skill == "fish":
        return BodyAction(verb="native", name=FISH, request_id=request_id)
    if skill == "collect":
        count = step.get("count", 1)
        if type(count) is not int or not 1 <= count <= 4:
            raise ValueError("collect accepts 1..4 visible reachable blocks")
        mature = step.get("mature", False)
        if not isinstance(mature, bool):
            raise ValueError("mature must be true or false")
        args = {"block": item_id(step.get("block")), "count": count}
        if mature:
            args["mature"] = True
        return BodyAction(verb="native", name=COLLECT, args=args, request_id=request_id)
    if skill in {"stow", "take"}:
        count = step.get("count")
        if type(count) is not int or not 1 <= count <= 64:
            raise ValueError(f"{skill} requires count 1..64")
        args = {"item": item_id(step.get("item")), "count": count, "operation": skill}
        if "at" in step:
            coords = step["at"]
            if not isinstance(coords, list) or len(coords) != 3 or any(type(v) is not int or abs(v) > 30_000_000 for v in coords):
                raise ValueError(f"{skill} at requires three absolute integer coordinates")
            args.update(zip("xyz", coords))
        return BodyAction(verb="native", name=TRANSFER, args=args, request_id=request_id)
    if skill in {"use", "build"}:
        at = step.get("at")
        if skill == "build":
            anchors = step.get("anchors")
            if not isinstance(anchors, list) or len(anchors) != 1:
                raise ValueError("build needs exactly one absolute anchor on flat solid terrain")
            at = anchors[0]
        if not isinstance(at, list) or len(at) != 3 or any(type(v) is not int or abs(v) > 30_000_000 for v in at):
            raise ValueError(f"{skill} requires three absolute integer coordinates in the current dimension")
        xyz = dict(zip("xyz", at))
        if skill == "build":
            material = item_id(step.get("material"))
            if material not in SOLID_BUILD_MATERIALS:
                raise ValueError("build supports cobblestone, stone, stone bricks, bricks and ordinary wooden planks")
            return BodyAction(verb="native", name=BUILD, args={**xyz, "material": material}, request_id=request_id)
        return BodyAction(verb="native", name=USE, args=xyz, request_id=request_id)
    if skill == "chat":
        text = step.get("text")
        if not isinstance(text, str) or not 1 <= len(text) <= 180 or any(ord(c) < 32 for c in text) or text.lstrip().startswith("/"):
            raise ValueError("chat requires 1..180 characters of plain chat")
        return BodyAction(verb="chat", args={"text": text}, request_id=request_id)
    item = item_id(step.get("item"))
    if skill == "equip":
        hand = step.get("hand", "main")
        if hand not in ("main", "off"):
            raise ValueError("equip requires hand main or off")
        return BodyAction(verb="native", name=HAND, args={"item": item, "hand": hand}, request_id=request_id)
    if skill == "eat":
        if item not in (*NPC_MEAL_FOODS, "minecraft:golden_apple"):
            raise ValueError("eat supports ordinary food from the current catalogue and golden apples")
        if item == "minecraft:golden_apple":
            return BodyAction(verb="use_item", args={"item": item}, request_id=request_id)
        return BodyAction(verb="native", name=EAT, args={"item": item}, request_id=request_id)
    count = step.get("count", 1)
    if len(item)>128 or type(count) is not int or not 1 <= count <= 64:
        raise ValueError("craft requires an exact recipe ID and output count 1..64")
    if "useNearbyTable" in step and type(step["useNearbyTable"]) is not bool:
        raise ValueError("craft useNearbyTable requires a boolean")
    options = {"useNearbyTable": step["useNearbyTable"]} if "useNearbyTable" in step else {}
    return BodyAction(verb="native", name=CRAFT, args={"recipeId": item, "count": count, **options}, request_id=request_id)


class SkillsBody(CraftingNumenBody):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.skill_actions = OrderedDict()

    async def snapshot(self):
        port = self.port
        fence = port.generation()
        snapshot = await super().snapshot()
        if port is not self.port or fence != port.generation():
            raise ValueError("observation_controller_changed")
        return snapshot

    def observation_scope(self, snapshot):
        return observation_scope(self.port, snapshot)

    def public_snapshot(self, sample):
        return {**sample.model_dump(mode="json", exclude={"text"}), **self.observation_scope(sample),
                "ownerId": self.port.cfg["ownerId"]}

    def capabilities(self):
        caps = super().capabilities()
        if caps.supports("equip"):
            caps.native_actions.append(NativeAction(name=HAND, description="Select and verify an exact hand item."))
        if caps.supports("move"):
            caps.native_actions.append(NativeAction(name=USE, description="Interact with a verified nearby door or workbench."))
        if caps.supports("native", "nourish"):
            caps.native_actions.append(NativeAction(name=EAT, description="Eat and verify an exact named food."))
        if caps.supports("native", "craft"):
            caps.native_actions.append(NativeAction(name=CRAFT, description="Craft an exact batch and close the verified empty workbench."))
        if caps.supports("inventory"):
            caps.native_actions.extend([
                NativeAction(name=CONTAINER, description="Read your current menu or close it through the guarded native API.",
                             read_only=False, input_schema=CONTAINER_SCHEMA),
                NativeAction(name=TRADE, description="Preview offers or execute bounded native trades (1..4) with a nearby villager or Shopkeeper.",
                             read_only=False, input_schema=TRADE_SCHEMA),
                NativeAction(name=TRANSFER, description="Verify a counted transfer at an explicit or nearby vanilla chest."),
                NativeAction(name=FISH, description="Fish once at the present shore and verify the catch."),
                NativeAction(name=COLLECT, description="Collect up to four visible and reachable blocks; verify the drops."),
                NativeAction(name=BUILD, description="Place one solid block by clicking a reachable flat support."),
            ])
        if caps.supports("move") and caps.supports("inventory"):
            caps.native_actions.append(NativeAction(name=EXTENDED, description="Run a registered Lua toolkit method with typed arguments."))
        return caps

    def remember_skill(self, action):
        self.skill_actions[action.request_id] = action
        self.skill_actions.move_to_end(action.request_id)
        if len(self.skill_actions) > self.LEDGER:
            self.skill_actions.popitem(last=False)

    def restore_request(self, action):
        super().restore_request(action)
        if action.name in NATIVE_SKILLS or action.name == SURVEY:
            self.remember_skill(action)

    async def _do_act(self, action, request_id):
        if action.name == SURVEY:
            if set(action.args) - {"ladders"} or type(action.args.get("ladders", False)) is not bool:
                raise ArgumentError("survey accepts only an optional ladders boolean")
            self.remember_skill(action)
            code = LADDER_SURVEY_LUA if action.args.get("ladders") else self.workshop.script()
            raw = await self.port.call("lua", {"code": code}, request_id)
            return self.skill_receipt(action, raw, request_id)
        direct = action.name == DIRECT_WALK
        if action.verb == "move" and (direct or action.args.get("walkOnly") or "radius" in action.args or
                                      getattr(self.port, "dialect", None) == "numen-hosted-0.1.5"):
            original_code = None
            # Keep the original MCP request fingerprint on upgraded walks.
            if not direct and (action.args.get("walkOnly") or "radius" in action.args):
                if "viaLadder" not in action.args:
                    original_code = bounded_goto_code(action.args, legacy=True)
            elif "column" not in action.args:
                coords = dict(zip("xyz", map(lua_num, xyz(action.args))))
                dialect = LUA_DIALECTS[getattr(self.port, "dialect", "numen-paper")]
                original_code = "return " + dialect["move"].format(**coords)
            # Column walks have no legacy signature. Bind the full Lua including dimension.
            raw = await self.port.start_walk(bounded_goto_code(action.args, direct=direct), request_id,
                                             original_code=original_code)
            receipt = self.receipt(request_id, "move", raw.status, raw.text[:4000],
                                   execution_id=raw.execution_id, data=raw.data)
            if receipt.terminal and (direct or not (action.args.get("walkOnly") or "radius" in action.args)):
                self.emit("action_result", raw.text[:500] or f"move {raw.status}", request_id=request_id,
                          status=raw.status, data={"verb": "move"})
            return receipt
        if action.name not in NATIVE_SKILLS:
            return await super()._do_act(action, request_id)
        self.remember_skill(action)
        arguments = action.args
        if action.name == EXTENDED:
            code = program(arguments["method"], arguments["arguments"])
        elif action.name == CRAFT:
            recipe, count = _craft_parameters(arguments)
            code = _craft_code(recipe, count, close_after=True, use_nearby_table=arguments.get("useNearbyTable", False))
        elif action.name == CONTAINER:
            validate_container(arguments)
            code = program(CONTAINER, arguments)
        elif action.name == TRADE:
            validate_trade(arguments)
            code = program(TRADE, arguments)
        else:
            method = {
                TRANSFER: "transfer", FISH: "fish", COLLECT: "collect", BUILD: "build",
                USE: "use", HAND: "equip", EAT: "eat",
            }[action.name]
            if action.name in (TRANSFER, BUILD, USE) and "x" in arguments:
                arguments = {key: value for key, value in arguments.items() if key not in "xyz"}
                arguments["at"] = at(action.args)
            code = program(method, arguments)
        raw = await self.port.call("lua", {"code": code}, request_id)
        return self.skill_receipt(action, raw, request_id)

    def skill_receipt(self, action, raw, request_id, *, recovered=False):
        if action.name == SURVEY:
            if raw.status not in {"accepted", "unknown"}:
                raw = ladder_result(raw) if action.args.get("ladders") else read_survey(raw, recovered=recovered)
        elif action.name == EXTENDED:
            from extended_skills import measured_combat_task
            background = measured_combat_task(self.port, action, raw) if request_id == action.request_id else None
            raw = background or measured_extended(raw, action.args["method"])
        elif action.name in (TRANSFER, FISH, COLLECT, BUILD):
            raw = measured_activity(action, raw)
        elif action.name == EAT:
            raw = measured_meal(raw)
        elif action.name == CRAFT:
            raw = _craft_receipt(raw, *_craft_parameters(action.args))
            if not recovered:
                self.workshop.note(raw)
        elif action.name == USE and raw.status == "rejected":
            raw = diagnose(raw, target=[action.args.get(k) for k in "xyz"])
            if not recovered:
                self.workshop.note(raw)
        elif action.name == CONTAINER:
            raw = measured_container(raw, action.args["operation"], request_id)
        elif action.name == TRADE:
            raw = measured_trade(raw, action.args["operation"], request_id)
        elif action.name == USE and raw.status == "completed":
            lines = _stdout(raw.text)
            facts = [match[1] for line in lines if (match := USE_RESULT.fullmatch(line))]
            if len(facts) == 1:
                return self.receipt(request_id, "native", "completed", facts[0], data={"effect": facts[0]})
            blocked = next((line.removeprefix("QD_SKILL_USE_BLOCKED ") for line in lines
                            if line.startswith("QD_SKILL_USE_BLOCKED ")), None)
            if blocked:
                return self.receipt(request_id, "native", "rejected", blocked)
            return self.receipt(request_id, "native", "unknown", "Block interaction effect not verified. Read the original receipt.")
        elif raw.status == "completed":
            hand = action.args["hand"]
            held = [m[2] for line in _stdout(raw.text) if (m := HAND_RESULT.fullmatch(line)) and m[1] == hand]
            if held != [action.args["item"]]:
                return self.receipt(request_id, "native", "unknown", "Could not verify the selected hand. Read the original receipt and inventory.",
                                    data={"itemId": action.args["item"], "hand": hand})
            return self.receipt(request_id, "native", "completed", "Equipped the requested item.",
                                data={"itemId": held[0], "hand": hand})
        return self.receipt(request_id, "native", raw.status, raw.text[:4000], execution_id=raw.execution_id, data=raw.data)

    async def _do_result(self, request_id, previous):
        action = self.skill_actions.get(request_id)
        if not action:
            return await super()._do_result(request_id, previous)
        raw = await self.port.result(request_id)
        if raw is None or raw.status in {"accepted", "unknown"}:
            return previous
        result = self.skill_receipt(action, raw, request_id, recovered=True)
        return self.settle(request_id, result.status, result.text, result.data) or previous


class SkillSequence:
    """One explicit sequence at a time. The existing native driver still owns every action."""
    def __init__(self, body, journal, body_id, control, in_flight, emit, *, attempts=None):
        self.body, self.journal, self.body_id = body, journal, body_id
        self.control, self.in_flight, self.emit = control, in_flight, emit
        self.attempts = attempts if attempts is not None else GoalAttempts(journal, body_id)
        self.task = None
        self.backoff = ClickBackoff()
        self._live_call = None
        row = journal.db.execute("SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.name')=? "
                                 "ORDER BY rowid DESC LIMIT 1", (body_id, SEQUENCE)).fetchone()
        self.latest = row[0] if row else None

    @property
    def busy(self):
        return self.task is not None and not self.task.done()

    def _same_landing(self, entry, observed):
        scope = self.body.observation_scope(observed)
        return (observed.life_state == "alive" and self.control.state() == "ready"
                and entry.get("dimension") == scope["worldKey"]
                and all(entry.get(k) == v for k, v in scope.items()))

    def state(self, request_id=None):
        request_id = request_id or self.latest
        if request_id is None:
            return {"status": "idle"}
        action = self.journal.action(self.body_id, request_id)
        if action is None or action.name != SEQUENCE:
            return {"request_id": request_id, "status": "unknown", "reason": "sequence_request_not_found"}
        original = self.journal.receipt(self.body_id, request_id)
        if original is None or (original.status == "accepted" and not (self.busy and request_id == self.latest)):
            outcome = dict(original.data) if original else {}
            return {**outcome, "request_id": request_id, "status": "unknown", "terminal": False,
                    "reason": "sequence_interrupted_check_original_step_ids"}
        view = {"request_id": request_id, "status": original.status, "terminal": original.terminal,
                **(original.data or {})}
        # Volatile, read-time evidence of a pending parent event, never a
        # journal state or an assertion that Minecraft accepted the child.
        if view.get("reason") == "workbenches_timed_out_switch_activity":
            view.update(retry_allowed=False, nextCheck=(
                "两处工作台都在交互前超时。暂缓这个配方，不再换台或反复查询。"
                "先推进其他委托、补给或探索，普通背包合成仍可用。"))
        view.pop("waitingForCall", None)
        if (self._live_call and self.busy and request_id == self.latest and original.status == "accepted"
                and not original.terminal and self.control.state() == "ready"):
            port, fence, proof = self._live_call
            outcomes = view.get("outcomes", [])
            if (proof["parentId"] == request_id and proof["stepIndex"] == view.get("steps_completed")
                    and len(outcomes) == proof["stepIndex"] + 1 and outcomes[-1]["status"] == "unknown"
                    and outcomes[-1]["request_id"] == proof["childId"] and outcomes[-1]["skill"] == proof["skill"]
                    and port is getattr(self.body, "port", None) and port.attached
                    and port.generation() == fence and not port.closing and not port.lost and not port.transport_recovering):
                view["waitingForCall"] = dict(proof)
        return view

    async def _check_room(self, room, require_inside=False):
        if not room:
            return True
        command = BodyAction(verb="command", request_id="qs_" + uuid4().hex,
                             args={"line": f"/mycli dungeon status {room['site']} --json"})
        try:
            async with asyncio.timeout(6):
                return goto_check_room(await self.body.act(command), room, require_inside)
        except Exception:
            return False

    async def current_goto_scene(self):
        if self.control.state() != "ready":
            return None
        try:
            async with asyncio.timeout(6):
                return goto_scene(await self.body.snapshot())
        except Exception:
            return None

    async def reconcile_last_walk(self):
        """Read a locally terminal native child only. Never restart a sequence or its tail."""
        if self.busy or self.control.state() != "ready" or not self.latest:
            return
        parent = self.latest
        view = self.state(parent)
        outcomes = view.get("outcomes") or []
        if (view.get("status") != "unknown" or view.get("reason") != "step_not_verified"
                or view.get("steps_completed") != 0 or len(outcomes) != 1):
            return
        original = self.journal.action(self.body_id, parent)
        steps = original.args.get("steps", []) if original else []
        rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
        step = outcomes[0]
        if (len(steps) != 1 or steps[0].get("skill") != "goto" or step.get("skill") != "goto"
                or step.get("request_id") != rid or step.get("status") != "accepted"):
            return
        child = self.journal.action(self.body_id, rid)
        receipt = self.journal.receipt(self.body_id, rid)
        if (not child or child.request_id != rid or child.verb != "move" or child.name
                or child.args != step.get("target") or not receipt or receipt.verb != "move"
                or receipt.request_id != rid or not hosted_walk_pending(child, receipt)):
            return
        port = self.body.port
        if port.body != self.body_id:
            return
        cached = port.ledger.get(rid, port.task_connection)
        if (cached and cached.get("status") == "completed" and not receipt.terminal
                and steps[0].get("walkOnly") is True and not child.name
                and self._matches_walk(steps[0], step, child, receipt, pending_read=True)):
            # A background finish may have arrived after the last poll. The walk
            # ledger proves native execution only. Never award arrival from here.
            signature = hashlib.sha256(json.dumps(["lua", {"code": bounded_goto_code(
                child.args, legacy=True)}], sort_keys=True).encode()).hexdigest()
            connection = cached["data"].get("connection")
            if (not connection or cached["data"].get("fingerprint") != signature
                    or receipt.execution_id not in (None, cached["execution_id"])
                    or step.get("generation") not in (lease_digest(port.cfg, connection, 2),
                        lease_digest(port.cfg, port.boot, port.epoch) if connection == port.task_connection else None)):
                return
            self.body.restore_request(child)
            final = await self.body.result(rid)
            if (self.body.port is port and self.control.state() == "ready" and not self.busy
                    and self.latest == parent and self.state(parent) == view
                    and self.journal.receipt(self.body_id, rid) == receipt
                    and self.journal.action(self.body_id, rid) == child and final.request_id == rid
                    and final.verb == "move" and final.status == "completed" and final.terminal
                    and final.data == cached["data"] and final.text == cached["text"][:4000]
                    and port.ledger.get(rid, port.task_connection) == cached):
                self.journal.settle(self.body_id, final)
        elif cached and cached.get("status") == "rejected" and cached.get("execution_id") is None:
            # HostedMcpPort.result reads this immutable terminal record before any RPC.
            # Use the normal receipt path, never dispatch a walk or resume a tail.
            await self.read_back(parent)

    def _interrupted_walk(self, parent, view):
        """Match the gap between recording a finished walk and observing its landing."""
        if (self.busy or self.control.state() != "ready" or self.latest != parent
                or getattr(getattr(self.body, "port", None), "body", None) != self.body_id
                or view.get("request_id") != parent or view.get("status") != "unknown"
                or view.get("reason") != "sequence_interrupted_check_original_step_ids"
                or view.get("steps_completed") != 0 or len(view["outcomes"]) != 1):
            return None
        original = self.journal.action(self.body_id, parent)
        saved = self.journal.receipt(self.body_id, parent)
        if (not original or original.request_id != parent or original.verb != "native" or original.name != SEQUENCE
                or not saved or saved.request_id != parent or saved.verb != SEQUENCE or saved.terminal
                or saved.status != "unknown"):
            return None
        steps = original.args.get("steps")
        entry = view["outcomes"][0]
        rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
        if (not isinstance(steps, list) or len(steps) != 1 or not isinstance(steps[0], dict)
                or steps[0].get("skill") != "goto" or entry.get("skill") != "goto"
                or entry.get("request_id") != rid or entry.get("status") != "completed"):
            return None
        child = self.journal.action(self.body_id, rid)
        receipt = self.journal.receipt(self.body_id, rid)
        if (not child or child.request_id != rid or not receipt or receipt.request_id != rid
                or receipt.verb != "move" or not receipt.terminal or receipt.status != "completed"
                or not self._matches_walk(steps[0], entry, child, receipt)):
            return None
        return child if self._last_dispatch(rid) else None

    @staticmethod
    def _matches_walk(step, entry, child, receipt, *, pending_read=False):
        origin, dimension = entry.get("origin_scene"), entry.get("dimension")
        if (not dimension or entry.get("worldKey") != dimension or not entry.get("generation")
                or not isinstance(origin, dict) or origin.get("dimension") != dimension
                or not isinstance(origin.get("block"), list) or len(origin["block"]) != 3
                or any(type(v) is not int or abs(v) > WORLD_COORDINATE_LIMIT for v in origin["block"])):
            return False
        # Recompile relative coordinates against the original origin, never today's position.
        try:
            expected = resolve_goto(compile_step(step, child.request_id), dict(zip("xyz", origin["block"])))
        except ValueError:
            return False
        if "dimension" in step and dimension_id(step["dimension"]) != dimension:
            return False
        data = receipt.data if isinstance(receipt.data, dict) else {}
        return (entry.get("skill") == "goto" and entry.get("target") == expected.args and child == expected
                and data.get("originalRequestId", child.request_id) == child.request_id
                # A pending admission explicitly says not reached. It can
                # authorize a read of the same child, never an arrival.
                and (data.get("targetReached", True) is True or
                     (pending_read and hosted_walk_pending(child, receipt)))
                and all(data.get(k, dimension) == dimension for k in ("worldKey", "world_key"))
                and all(k not in data or data[k] == entry.get(k)
                        for k in ("generation", "worldUuid", "instanceId")))

    def _last_dispatch(self, rid):
        # A later action could have independently reached the goal. Only a
        # confirmed native inventory read has no movement or menu effects.
        last = self.journal.db.execute("""
            SELECT id FROM dispatch WHERE body=? AND NOT coalesce((
                json_extract(action,'$.verb')='inventory' AND json_extract(action,'$.name') IS NULL
                AND json_extract(action,'$.args')='{}' AND json_extract(receipt,'$.verb')='inventory'
                AND json_extract(receipt,'$.request_id')=id AND json_extract(receipt,'$.terminal')=1
                AND json_extract(receipt,'$.status')='completed'
            ),0) ORDER BY rowid DESC LIMIT 1""", (self.body_id,)).fetchone()
        return bool(last and last[0] == rid)

    async def _read_interrupted_walk(self, parent, view):
        child = self._interrupted_walk(parent, view)
        if child is None:
            return view
        entry = view["outcomes"][0]
        try:
            with self.in_flight():
                async with asyncio.timeout(6):
                    started = datetime.now(timezone.utc)
                    observed = await self.body.snapshot()
                    if (not started <= observed.sampled_at <= datetime.now(timezone.utc)
                            or not (scene := goto_scene(observed))
                            or not self._same_landing(entry, observed)
                            or not goto_arrived(child, observed, entry["dimension"])
                            or not await self._check_room(child.args.get("room"), require_inside=True)
                            or not self._same_landing(entry, observed)):
                        return view
        except Exception:
            return view
        # Neither a concurrent read nor a changed controller may overwrite the result.
        latest = self.state(parent)
        if latest != view or self._interrupted_walk(parent, latest) != child:
            return latest
        arrival = {"dimension": scene["dimension"], "start": entry["origin_scene"]["block"], "end": scene["block"]}
        self.save(parent, "completed", 1, [{**entry, "arrival": arrival}], version=view.get("toolkit_version"))
        return self.state(parent)

    async def read_back(self, request_id=None):
        view = self.state(request_id)
        outcomes = view.get("outcomes", [])
        if view["status"] == "unknown" and outcomes and outcomes[-1]["status"] == "completed":
            return await self._read_interrupted_walk(request_id or self.latest, view)
        if (view["status"] != "unknown" or self.busy or not outcomes
                or outcomes[-1]["status"] not in ("accepted", "unknown")):
            return view
        step_id = outcomes[-1]["request_id"]
        child = self.journal.action(self.body_id, step_id)
        if not child or child.request_id != step_id:
            return view
        original = self.journal.action(self.body_id, view["request_id"])
        done = view.get("steps_completed", 0)
        expected_id = "csk_" + hashlib.sha256(f"{view['request_id']}:{len(outcomes)}".encode()).hexdigest()[:36]
        if (not original or original.request_id != view["request_id"] or original.name != SEQUENCE
                or step_id != expected_id or done != len(outcomes) - 1 or done >= len(original.args["steps"])):
            return view
        # A direct read of the child may already have settled its original receipt.
        receipt = self.journal.receipt(self.body_id, step_id)
        if receipt is None or not receipt.terminal:
            if self.control.state() != "ready":
                return view
            self.body.restore_request(child)
            try:
                async with asyncio.timeout(6):
                    observed_receipt = await self.body.result(step_id)
            except Exception:
                return view
            latest = self.journal.receipt(self.body_id, step_id)
            if latest is not None and latest.terminal:
                receipt = latest
            else:
                receipt = observed_receipt
                if (receipt is None or not receipt.terminal or receipt.request_id != step_id
                        or receipt.verb != child.verb):
                    return view
                self.journal.settle(self.body_id, receipt)
        if receipt.request_id != step_id or receipt.status in ("accepted", "unknown") or receipt.verb != child.verb:
            return view
        settled = {**outcomes[-1], "status": receipt.status, "text": receipt.text[:240]}
        if child.name in (TRANSFER, FISH, COLLECT, BUILD, EXTENDED) and isinstance(receipt.data, dict):
            settled["effect"] = receipt.data
        remember_no_path(original.args["steps"], child, receipt, settled)
        complete = receipt.status == "completed"
        if complete and child.verb == "move":
            if (self.control.state() != "ready" or self.busy or self.latest != view["request_id"]
                    or not self._last_dispatch(step_id)
                    or not self._matches_walk(original.args["steps"][done], settled, child, receipt)):
                return view
            try:
                started = datetime.now(timezone.utc)
                observed = await self.body.snapshot()
                complete = (started <= observed.sampled_at <= datetime.now(timezone.utc)
                            and self._same_landing(settled, observed)
                            and goto_arrived(child, observed, settled.get("worldKey"))
                            and await self._check_room(child.args.get("room"), require_inside=True)
                            and self._same_landing(settled, observed)
                            and not self.busy and self._last_dispatch(step_id))
            except Exception:
                return view
        if complete and child.name == CRAFT:
            complete = (receipt.data or {}).get("goalStatus") == "complete"
        if receipt.status == "completed" and not complete:
            # The native action ended, but no goal readback is available.
            return view
        done += int(complete)
        all_done = complete and done == len(original.args["steps"])
        reason = None if all_done else "original_step_finished_remaining_steps_not_run" if complete else "original_step_rejected"
        latest_parent = self.state(view["request_id"])
        if latest_parent != view:
            return latest_parent
        self.save(view["request_id"], "completed" if all_done else "failed", done, [*outcomes[:-1], settled], reason,
                  version=view.get("toolkit_version"))
        return self.state(view["request_id"])

    async def submit_with_read_back(self, request_id, steps, *, can_submit=None):
        if (not self.busy and isinstance(steps, list) and len(steps) == 1
                and isinstance(steps[0], dict) and steps[0].get("skill") == "goto"
                and self.journal.action(self.body_id, request_id) is None):
            previous = self.attempts.original(sequence_goal(steps))
            previous_id = previous[0] if previous else self.latest
            previous_action = self.journal.action(self.body_id, previous_id) if previous_id else None
            if previous_action is not None and previous_action.args == {"steps": steps}:
                original = self.state(previous_id)
                outcomes = original.get("outcomes") or []
                if outcomes and (blocked_scene := outcomes[0].get("no_path_scene")):
                    scene = await self.current_goto_scene()
                    if scene is None:
                        return {**original, "reason": "goto_retry_position_unverified"}
                    if scene == blocked_scene:
                        return {**original, "reason": "same_goto_no_path_from_current_block"}
        if can_submit is not None and not can_submit():
            return {"request_id": request_id, "status": "rejected", "reason": "body_busy"}
        meal_parent = None
        if (isinstance(steps, list) and len(steps) == 1 and isinstance(steps[0], dict)
                and steps[0].get("skill") == "eat"):
            from meal_read import fresh_appetite
            meal_parent = await fresh_appetite(self, request_id, steps, can_submit)
            if can_submit is not None and not can_submit():
                return {"request_id": request_id, "status": "rejected", "reason": "body_busy"}
        view = self.submit(request_id, steps, meal_parent=meal_parent)
        if view["status"] != "unknown":
            return view
        settled = await self.read_back(view["request_id"])
        return view if settled["status"] == "unknown" else settled

    def submit(self, request_id, steps, *, meal_parent=None):
        if not isinstance(steps, list) or not 1 <= len(steps) <= 6:
            raise ValueError("provide 1..6 ordered skill steps")
        actions = []
        for index, step in enumerate(steps, 1):
            step_id = "csk_" + hashlib.sha256(f"{request_id}:{index}".encode()).hexdigest()[:36]
            try:
                if isinstance(step, dict) and "viaLadder" in step and len(steps) != 1:
                    raise ValueError("Verify a ladder crossing before continuing.")
                actions.append(compile_step(step, step_id))
            except ValueError as error:
                raise ValueError(f"Step {index}: {error}") from error
        parent = BodyAction(verb="native", name=SEQUENCE, args={"steps": steps}, request_id=request_id)
        original = self.journal.action(self.body_id, request_id)
        if original is not None:
            if original != parent:
                raise ValueError("sequence_request_id_conflict")
            return self.state(request_id)
        if self.busy:
            return {"request_id": self.latest, "status": "rejected", "reason": "body_busy_query_active_sequence"}
        goal = sequence_goal(steps)
        if goal is not None:
            original_attempt = self.attempts.original(goal)
            previous_id = original_attempt[0] if original_attempt else self.latest
            previous = self.journal.action(self.body_id, previous_id) if previous_id else None
            if (previous is not None and previous.args == parent.args
                    and not (meal_parent == previous_id and len(actions) == 1 and actions[0].name == EAT)):
                last = self.state(previous_id)
                if (len(actions) == 1 and actions[0].name == EAT
                        and (last.get("reason") == "meal_finished_consumption_unverified")):
                    return {**last, "retry_allowed":False, "nextCheck":
                            "旧进食消耗未核实，勿重发。先看当前饱食度和背包。身体空闲且饱食度≤14时，可用 numen_nourish 按现状补给；不要重复查询旧单。"}
                if last["status"] == "unknown":
                    return {**last, "reason": "same_sequence_has_unconfirmed_outcome"}
                partial = last["status"] in {"failed", "rejected"} and (
                    last.get("steps_completed", 0) or any(
                        step.get("effect", {}).get("moved", 0) > 0 or step.get("effect", {}).get("effectsPossible")
                        for step in last.get("outcomes", ())
                    )
                )
                if partial:
                    return {**last, "reason": "same_sequence_already_changed_world_resume_only_remaining_steps"}
        if self.control.state() != "ready":
            return {"request_id": request_id, "status": "rejected", "reason": "body_not_ready"}
        self.journal.begin(self.body_id, parent)
        if goal is not None:
            self.attempts.remember(goal, request_id)
        self.latest = request_id
        self.save(request_id, "accepted", 0, [])
        self.task = asyncio.create_task(self.run(request_id, steps, actions))
        return self.state(request_id)

    def save(self, request_id, status, done, outcomes, reason=None, *, version=None):
        data = {"steps_completed": done, "outcomes": outcomes, "toolkit_version": version or MANIFEST["version"]}
        if reason:
            data["reason"] = reason
        self.journal.settle(self.body_id, ActionReceipt(request_id=request_id, verb=SEQUENCE, status=status,
                            terminal=status not in ("accepted", "unknown"), data=data))

    async def _await_step(self, action, receipt):
        for poll, delay in enumerate(STEP_POLLS + WALK_POLLS):
            if receipt.status != "accepted" or receipt.terminal:
                break
            if poll >= len(STEP_POLLS) and not hosted_walk_pending(action, receipt):
                break
            if self.control.state() != "ready":
                break
            await asyncio.sleep(delay)
            if self.control.state() != "ready":
                break
            observed = await self.body.result(action.request_id)
            if observed.request_id != action.request_id or observed.verb != action.verb:
                raise ValueError("unrelated_step_receipt")
            self.journal.settle(self.body_id, observed)
            receipt = observed
        return receipt

    async def run(self, request_id, steps, actions):
        outcomes, done = [], 0
        status, reason = "unknown", "sequence_interrupted_check_original_step_ids"
        try:
            async with asyncio.timeout(120):
                with self.in_flight():
                    start = await self.body.snapshot()
                    if not start.dimension or start.life_state != "alive":
                        status, reason = "rejected", "live_body_state_unavailable"
                        return
                    scope = self.body.observation_scope(start)
                    expected_dimension = scope["worldKey"]
                    for step, action in zip(steps, actions):
                        if self.control.state() != "ready":
                            status, reason = "rejected", "body_unavailable_before_next_step"
                            return
                        before = await self.body.snapshot()
                        if self.body.observation_scope(before) != scope or before.life_state != "alive":
                            status, reason = "rejected", "world_or_life_state_changed"
                            return
                        child = {"skill": step["skill"], "request_id": action.request_id, "status": "unknown"}
                        if step["skill"] == "transit":
                            child.update(scope)
                        if step["skill"] == "goto":
                            if "dimension" in step and dimension_id(step["dimension"]) != expected_dimension:
                                status, reason = "rejected", "goto_dimension_mismatch"
                                return
                            try:
                                action = resolve_goto(action, before.position)
                            except ValueError as error:
                                status, reason = "rejected", str(error)
                                return
                            if not await self._check_room(action.args.get("room")):
                                status, reason = "rejected", "original_dungeon_room_unverified"
                                return
                            child["dimension"] = expected_dimension
                            child.update(scope)
                            child["target"] = action.args
                            child["origin_scene"] = goto_scene(before)
                        click = self.backoff.key(scope, goto_scene(before), step, action)
                        if held := self.backoff.held(click):
                            status = "failed" if done else "rejected"
                            reason = {"multiple_sites": "workbenches_timed_out_switch_activity",
                                      "table": "same_workbench_timed_out_twice_switch_activity",
                                      "feet": "same_click_timeout_check_inventory_or_change_position"}[held]
                            return
                        outcomes.append(child)
                        self.save(request_id, "accepted", done, outcomes)
                        self.journal.begin(self.body_id, action)
                        port = getattr(self.body, "port", None)
                        if (action.name in (USE, CRAFT) and isinstance(self.body, SkillsBody)
                                and re.fullmatch(r"[0-9a-f]{64}", scope.get("generation") or "")):
                            self._live_call = (port, port.generation(), dict(
                                event="numen.skill_result", parentId=request_id, childId=action.request_id,
                                stepIndex=done, skill=step["skill"], worldKey=scope["worldKey"],
                                generation=scope["generation"]))
                        try:
                            receipt = await self.body.act(action)
                        finally:
                            self._live_call = None
                        # The existing driver correlates and reads the original action. A
                        # late/unverified effect never causes a new dispatch or runs the tail.
                        if receipt.request_id != action.request_id or receipt.verb != action.verb:
                            raise ValueError("unrelated_step_receipt")
                        self.journal.settle(self.body_id, receipt)
                        if hosted_walk_pending(action, receipt):
                            child["status"] = "accepted"
                            self.save(request_id, "accepted", done, outcomes)
                        receipt = await self._await_step(action, receipt)
                        self.backoff.record(click, receipt)
                        child.update(status=receipt.status, text=receipt.text[:240])
                        if action.name in (TRANSFER, FISH, COLLECT, BUILD, EXTENDED) and isinstance(receipt.data, dict):
                            child["effect"] = receipt.data
                        if (action.name == USE and isinstance(receipt.data, dict)
                                and receipt.data.get("reason") == "block_interaction_timeout"):
                            child["effect"] = {key: receipt.data[key] for key in (
                                "reason", "attemptedBlock", "nextCheck", "next_safe_read") if key in receipt.data}
                        if action.name == CRAFT and isinstance(receipt.data, dict):
                            measured = receipt.data
                            if (measured.get("kind") == "craft" and measured.get("recipeId") == action.args["recipeId"]
                                    and measured.get("requested") == action.args["count"]):
                                # The adapter already validated the native batch. Persist
                                # partial effects too so the next ID cannot repeat them.
                                child["effect"] = {k: measured[k] for k in (
                                    "recipeId", "requested", "crafted", "carrying", "remaining",
                                    "goalStatus", "reason", "tableCleanupUnconfirmed", "shortage", "nextCheck",
                                    "next_safe_read", "attemptedBlock") if k in measured}
                                if type(measured.get("crafted")) is int and measured["crafted"] > 0:
                                    child["effect"]["effectsPossible"] = True
                        if self.backoff.held(click) == "table":
                            child["text"] = "同一处交互已连续超时两次，换站位也无效。先核对背包，改选其他任务或到另一处，不要反复重试。"
                            if child.get("effect"):
                                child["effect"]["nextCheck"] = child["text"]
                        if receipt.status != "completed" or not receipt.terminal:
                            remember_no_path(steps, action, receipt, child)
                            status = "unknown" if not receipt.terminal else "failed"
                            reason = ("no_material" if action.name == CRAFT and receipt.terminal
                                      and receipt.status == "rejected"
                                      and child.get("effect", {}).get("reason") == "no_material"
                                      else "step_not_verified")
                            return
                        if action.name == CRAFT and (receipt.data or {}).get("goalStatus") != "complete":
                            child["status"] = "partial"
                            status, reason = "failed", "requested_craft_quantity_not_verified"
                            return
                        if step["skill"] == "goto":
                            read_started = datetime.now(timezone.utc)
                            observed = await self.body.snapshot()
                            matches = self._matches_walk(step, child, action, receipt)
                            if (matches and len(steps) == 1 and "room" not in step and self._same_landing(child, observed)
                                    and missed_waypoint(action, receipt, read_started, observed, expected_dimension)):
                                child.update(status="failed", landing=goto_scene(observed),
                                             text="移动已结束，但没有在目标位置站稳。请查看当前高度和附近地面，避开梯井，另选有支撑的落脚点。")
                                status, reason = "failed", "walk_landing_changed"
                                return
                            if (not matches
                                    or not self._same_landing(child, observed)
                                    or not goto_arrived(action, observed, expected_dimension)
                                    or not await self._check_room(action.args.get("room"), require_inside=True)
                                    or not self._same_landing(child, observed)):
                                child["status"] = "unknown"
                                status, reason = "unknown", "arrival_position_unverified"
                                return
                            # The observation is the actor's own position. A received
                            # target coordinate or text alone cannot establish movement.
                            start_pos = before.position or {}
                            if (expected_dimension and observed.life_state == "alive"
                                    and all(type(start_pos.get(k)) in (int, float) and math.isfinite(start_pos[k])
                                            for k in "xyz")):
                                child["arrival"] = {
                                    "dimension": expected_dimension,
                                    "start": [math.floor(start_pos[k]) for k in "xyz"],
                                    "end": [math.floor(observed.position[k]) for k in "xyz"],
                                }
                        if step["skill"] == "transit":
                            after = await self.body.snapshot()
                            destination = self.body.observation_scope(after)
                            if after.life_state != "alive" or destination["generation"] != scope["generation"]:
                                status, reason = "unknown", "transit_controller_or_life_changed"
                                return
                            child["observedAfterTransit"] = destination
                            scope = destination
                            expected_dimension = scope["worldKey"]
                        done += 1
                        self.save(request_id, "accepted", done, outcomes)
                    status, reason = "completed", None
        except asyncio.CancelledError:
            raise
        except Exception:
            # Every potentially dispatched step already has its original ID.
            status, reason = "unknown", "sequence_interrupted_check_original_step_ids"
        finally:
            # No child even began for this step. Do not strand a parent that has no
            # pending request to reconcile. Already dispatched children keep their IDs.
            if status == "unknown" and len(outcomes) == done and done < len(actions):
                status, reason = ("failed" if done else "rejected"), "observation_unavailable_before_dispatch"
            self.save(request_id, status, done, outcomes, reason)
            self.emit({"event": {"kind": "skill_sequence", "receipt": self.state(request_id)}})

    async def stop(self):
        if self.busy:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
