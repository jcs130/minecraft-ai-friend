"""Typed gameplay bindings for the existing fenced Numen driver.

The bridge still dispatches each resulting BodyAction through its normal
journal. The command wrapper can distinguish command delivery from a
server-authored effect; it never retries an uncertain action.
"""
from __future__ import annotations

import hashlib
import math
import json
import re
import time
from collections import OrderedDict
from dataclasses import replace

from agent_mc_harness.body import adventure, commission_craft, village_commissions
from agent_mc_harness.body.base import ArgumentError
from agent_mc_harness.body.numen import ITEM, NumenBody, PortResult, command_lua, measured_attack
from workshop import NEEDS, Workshop, diagnose, native_failure
from goal_attempts import PROSPECT, QUOTE_ID, recycle_args, recycle_slot
from team_travel import ENTRY_LINE, locate_target, structured_command, team_receipt, team_travel, unconfirmed
from toolkit import program
from agent_mc_harness.models import ActionReceipt, BodyAction, Capabilities, NativeAction


SKILL_ID = re.compile(r"[a-z0-9_]{1,48}")
# These base skills use the legacy /mycli cast grammar, which rejects
# --json. Native Vortex profession skills support the JSON option.
COMMON_CAST = frozenset({
    "home", "selfheal", "food", "blink", "starbolt", "frostnova", "give",
    "travel", "team", "support", "prospect", "night", "feather", "leap",
    "fireworks", "starlight",
})
TRAVEL = re.compile(
    r"MC_TRAVEL id=(?P<id>[a-z0-9_]{1,48}) mana=(?P<mana>[0-9]+) "
    r"dimension=(?P<dimension>[a-z0-9_.-]+:[a-z0-9_./-]+) "
    r"x=(?P<x>-?[0-9]+) y=(?P<y>-?[0-9]+) z=(?P<z>-?[0-9]+)"
)
CAST_LINE = re.compile(r"/mycli cast ([a-z0-9_]{1,48})(?: --json)?")
GOLDEN_APPLE = "minecraft:golden_apple"


def _player_command(line: str, request_id: str, capabilities: Capabilities) -> BodyAction:
    if not capabilities.supports("command"):
        raise ValueError("gameplay_command_unavailable")
    return BodyAction(verb="command", args={"line": line}, request_id=request_id)


def _native(name: str, args: dict, request_id: str, capabilities: Capabilities) -> BodyAction:
    action = next((value for value in capabilities.native_actions if value.name == name), None)
    if action is None or not action.input_schema:
        raise ValueError("gameplay_operation_not_advertised")
    spec = action.input_schema
    properties = spec.get("properties", {})
    if set(args) - properties.keys() or not set(spec.get("required", ())) <= set(args):
        raise ValueError("gameplay_arguments_do_not_match_catalogue")
    kind = args.get("kind")
    if "kind" in properties and (not isinstance(kind, str) or kind not in properties["kind"].get("enum", ())):
        raise ValueError("gameplay_kind_not_advertised")
    return BodyAction(verb="native", name=name, args=args, request_id=request_id)


def make_action(tool: str, args: dict, request_id: str, capabilities: Capabilities) -> BodyAction:
    """Translate a public tool suffix to an ordinary journaled body action.

    Adventure actions retain the driver's exact schema/condition validation
    and its existing measurements for crafting, deliveries and equipment.
    """
    if not isinstance(args, dict):
        raise ValueError("gameplay_arguments_must_be_an_object")
    if tool in (adventure.QUERY, adventure.ACT):
        return _native(tool, args, request_id, capabilities)
    if tool == CRAFT:
        _craft_parameters(args)
        return _native(CRAFT, args, request_id, capabilities)
    if tool == commission_craft.KIND:
        progress = args.get("expectedProgress")
        if set(args) != {"expectedProgress"} or type(progress) is not int or progress < 0:
            raise ValueError("craft_torches_requires_nonnegative_expectedProgress")
        return _native(adventure.ACT, {"kind": tool, **args}, request_id, capabilities)
    if tool == "use_item":
        item = args.get("item")
        if set(args) != {"item"} or not isinstance(item, str) or ":" not in item or not ITEM.fullmatch(item):
            raise ValueError("use_item_requires_namespaced_item")
        if not capabilities.supports("use_item"):
            raise ValueError("gameplay_item_use_not_advertised")
        return BodyAction(verb="use_item", args=args, request_id=request_id)
    if tool == "skills":
        kind = args.get("kind")
        if kind in ("list", "status"):
            if set(args) != {"kind"}:
                raise ValueError("skills_list_or_status_requires_only_kind")
            return _player_command(f"/mycli skills {kind} --json", request_id, capabilities)
        skill = args.get("skillId")
        if kind != "info" or set(args) != {"kind", "skillId"} or not isinstance(skill, str) or not SKILL_ID.fullmatch(skill):
            raise ValueError("skills_accepts_list_status_or_info_with_skillId")
        return _player_command(f"/mycli skills info {skill} --json", request_id, capabilities)
    if tool == "cast":
        skill = args.get("skillId")
        if set(args) != {"skillId"} or not isinstance(skill, str) or not SKILL_ID.fullmatch(skill):
            raise ValueError("cast_requires_exact_skillId")
        suffix = "" if skill in COMMON_CAST else " --json"
        return _player_command(f"/mycli cast {skill}{suffix}", request_id, capabilities)
    raise ValueError("unknown_gameplay_tool")


def command_transcript(port, action, *, current=False):
    # The public BodyAction text is clipped to 4000. Verify the whole
    # transcript from the local native ledger, including the command hash.
    saved = port.ledger.get(action.request_id, port.task_connection)
    raw = command_lua(action.args["line"], "numen_hosted")
    digest = hashlib.sha256(json.dumps(["lua", {"code": raw}], sort_keys=True).encode()).hexdigest()
    if (not saved or saved["status"] != "completed" or saved["execution_id"] is not None
            or saved["data"].get("fingerprint") != digest or not saved["data"].get("connection")
            or current and saved["data"]["connection"] != port.task_connection):
        return None
    return saved["text"]


def _stdout(text: str) -> list[str]:
    # The Numen transcript separates status/stderr from stdout. Match only
    # the program's captured command rows, never unrelated event traffic.
    output = text.replace("\r\n", "\n").partition("stdout:\n")[2].partition("\nstderr:\n")[0]
    return [re.sub(r"§.", "", line).strip() for line in output.splitlines()]


def _golden_apple_receipt(result: PortResult) -> PortResult:
    if result.status != "completed":
        return result
    lines = [line for line in _stdout(result.text) if line.startswith("QD_GOLDEN_APPLE ")]
    if lines == ["QD_GOLDEN_APPLE missing"]:
        return replace(result, status="failed", text="No golden apple in the backpack.",
                       data={"reason": "golden_apple_missing", "effectsApplied": False})
    if len(lines) == 1 and (sample := re.fullmatch(r"QD_GOLDEN_APPLE (\d+) (\d+) (\d+) (\d+)", lines[0])):
        before, after, hunger_before, hunger_after = map(int, sample.groups())
        if before == after + 1 and 0 <= hunger_before <= hunger_after <= 20:
            return replace(result, text="Consumed one golden apple. Read live health to check recovery.",
                           data={"itemUse": {"itemId": GOLDEN_APPLE, "mode": "consume", "consumed": 1,
                                             "countBefore": before, "countAfter": after,
                                             "hungerBefore": hunger_before, "hungerAfter": hunger_after}})
    return replace(result, status="unknown", text="Golden apple consumption unverified. Query the original request.",
                   data={"reason": "golden_apple_effect_unconfirmed", "next_safe_read": "numen_inventory"})


def _cast_refusal(line, skill):
    """Only exact, server-authored non-execution responses. No chat matching."""
    rejected = {"type": "cast_refusal", "skillId": skill, "success": False, "changed": False}
    if skill in COMMON_CAST:
        for pattern in (r"法术还需冷却 ([1-9][0-9]{0,3}) 秒；等待结束再施放一次，重复提交不会缩短冷却。",
                        r"此法术还需 ([1-9][0-9]{0,3}) 秒；等待结束后再施放，重复提交不会缩短冷却。"):
            if match := re.fullmatch(pattern, line):
                return dict(rejected, reason="cooldown", waitSeconds=int(match[1]))
        if skill == "selfheal" and line == "目标已经满血；靠近受伤友军再 /mycli cast heal，当前无需重复治疗。":
            return dict(rejected, reason="full_health")
        if skill == "starbolt" and line == "18 格准星和 12 格自动锁定都没找到怪物；未消耗魔力。":
            return dict(rejected, reason="no_valid_target")
        if line == "施法资源不足；/mycli skills info <ID> 查费用，备齐材料/经验；/mycli status 查魔力，等恢复足够再施法。":
            return dict(rejected, reason="missing_reagents")
    if line == (f"[RPG] [skill_locked] {skill} 尚未满足本职/等级/学习条件；"
                f"未施法、不扣魔力。下一步：/mycli skills info {skill}"):
        return dict(rejected, reason="skill_locked")
    if line == f"[RPG] [class_required] {skill} 需要先选择职业；未施法、不扣魔力。下一步：/mycli profession list":
        return dict(rejected, reason="class_required")
    return None


def _cast_record(line: str, skill: str) -> dict | None:
    if skill == "selfheal" and line in {"Sacred healing restores your health.", "圣愈术恢复了你的生命。"}:
        # The legacy command acknowledges this cast in its private stdout.
        # The amount restored still belongs to a fresh body observation.
        return {"type": "legacy_selfheal", "success": True}
    if skill == "food" and line in {"You feel less hungry.", "你感觉不那么饿了。"}:
        return {"type": "legacy_food", "success": True}
    travel = TRAVEL.fullmatch(line)
    if travel and travel["id"] == skill:
        record = travel.groupdict()
        for key in ("mana", "x", "y", "z"):
            record[key] = int(record[key])
        return {"type": "MC_TRAVEL", "success": True, **record}

    tag, _, data = line.partition(" ")
    if tag not in {"MC_RPG", "MC_PROFESSION_RESULT"}:
        return None
    try:
        row = json.loads(data)
    except ValueError:
        return None
    if not isinstance(row, dict) or type(row.get("success")) is not bool or row.get("queryOnly") is True:
        return None
    actual = row.get("skill", row.get("skillId", row.get("id")))
    if actual is not None and actual != skill:
        return None
    if tag == "MC_PROFESSION_RESULT" and (row.get("action") != "cast" or actual != skill):
        return None
    if row["success"] and tag == "MC_RPG" and actual is None:
        # Vortex write() returns this scoped receipt without repeating
        # the skill ID. Arbitrary JSON success markers are insufficient.
        if row.get("reason") != "completed" or row.get("saved") is not False or row.get("saveState") != "not_applicable":
            return None
    return {**row, "type": tag}


PUBLIC_TRAVEL_RESULT = re.compile(r"MC_TRAVEL target=(\S+) status=(pending|arrived|denied|unknown) reason=([a-z0-9_]+)")
DUNGEON_PRECONDITIONS = frozenset({
    "choose_difficulty", "walk_to_first_room", "site_busy", "site_cooldown", "muster_closed",
    "claim_previous_reward_first", "conquest_profession_required", "conquest_level_required",
    "previous_floor_required", "already_in_site_dungeon",
})
LEGACY_DUNGEON_REASON = re.compile(r"\[地下城\] .+（([a-z0-9_]+)）。")
ECONOMY_REJECTION = re.compile(
    r"^\[(insufficient_balance|invalid_offer_or_quantity|shop_offer_expired|shop_stock_unavailable|"
    r"shop_stock_pending|wallet_limit|shop_survival_required|economy_error|recycle_error)\]\s*(.*)$"
)
RECYCLE_DENIALS = {
    "quote": {"not_recyclable_or_protected", "invalid_slot", "invalid_source", "invalid_quantity",
              "usage_quote_chest_or_bag_slot_count"},
    "sell": {"quote_expired", "quote_unknown_or_consumed", "item_changed", "wallet_limit", "usage_sell_quote_id"},
    "list": {"usage_recycle_list_page"},
}
RECYCLE_PENDING = {"recycle_pending", "recycle_unverified", "money_pending", "money_unverified",
                   "economy_unavailable", "receipt_unavailable"}
RECYCLE_NEXT = "/mycli journal mine --json"


def _recycle_text(lines, operation, args):
    """Parse only EconomyPresentation's private, operation-specific lines."""
    if len(lines) == 1 and (m := re.fullmatch(r"\[([a-z_]+)\] .+", lines[0])):
        return [{"action": operation, "success": False, "reason": m[1]}]
    if operation == "list" and lines:
        end = re.fullmatch(r"【装备回收】第(\d+)/(\d+)页，共(\d+)项；.*", lines[-1])
        if end:
            rows = []
            for line in lines[:-1]:
                m = re.fullmatch(r"(bag|chest) 槽(\d+) · .+；单价 \d+金币。报价：/mycli trade recycle quote \1 \2 1", line)
                if not m:
                    return []
                rows.append({"action": "recycle_list", "source": m[1], "slot": int(m[2]), "success": True})
            return [*rows, {"action": "recycle_list_end", "page": int(end[1]), "pages": int(end[2]),
                            "total": int(end[3]), "success": True}]
    if len(lines) == 1 and operation == "quote" and len(args) in (3, 4):
        m = re.fullmatch(r"【回收报价】.+ ×(\d+)，可得 (\d+) 金币；尚未卖出，5分钟有效；不同槽位报价互不覆盖。"
                         r"确认：/mycli trade recycle sell ([a-f0-9-]+)；取消无需操作。", lines[0])
        if m:
            return [{"action": "quote", "success": True, "quantity": int(m[1]), "price": int(m[2]),
                     "quoteId": m[3], "source": args[1], "slot": args[2]}]
    if len(lines) == 1 and operation == "sell" and len(args) == 2:
        m = re.fullmatch(r"【回收成功】.+ ×(\d+)；金币 \+(\d+)，余额 \d+(?:\.\d+)?。购买补给：/mycli trade shop list", lines[0])
        if m:
            return [{"action": "sell", "success": True, "quantity": int(m[1]), "earned": int(m[2]), "quoteId": args[1]}]
    return []


def _recycle_outcome(args, lines, body_id):
    operation = args[0]
    record = {"type": "MC_ARENA_ECONOMY", "action": operation}
    slot = recycle_slot(*args[1:3]) if operation == "quote" and len(args) in (3, 4) else None
    if slot:
        record.update(scope=args[1], slot=int(args[2]))
    count = sum(line.startswith("MC_ARENA_ECONOMY ") for line in lines)
    if count:
        rows = list(_records(lines, "MC_ARENA_ECONOMY"))
        # ArenaEconomy issues its own UUID, shared by all rows on one page.
        # The Numen request ID is a different value and is checked separately.
        if (len(rows) != count or not isinstance(rows[0].get("requestId"), str)
                or not QUOTE_ID.fullmatch(rows[0]["requestId"])
                or any(row.get("requestId") != rows[0]["requestId"] or type(row.get("pending")) is not bool
                       or any(k in row and (not body_id or row[k] != body_id) for k in ("actorUuid", "playerUuid", "ownerUuid"))
                       for row in rows)
                or any(s.startswith(("[", "【回收成功】", "【回收报价】", "【装备回收】")) for s in lines)):
            return None
        record["serverRequestId"] = rows[0]["requestId"]
    else:
        rows = _recycle_text(lines, operation, args)
    if not rows:
        return None
    last = rows[-1]
    if len(rows) == 1 and (last.get("action") == operation
                           or (operation == "list" and last.get("action") == "recycle_list")):
        reason = last.get("reason")
        if last.get("success") is False and isinstance(reason, str):
            if operation == "sell" and "quoteId" in last and args[1:] != [last["quoteId"]]:
                return None
            if operation == "quote" and ("slot" in last or "source" in last) and (
                    not slot or recycle_slot(last.get("source"), last.get("slot")) != slot):
                return None
            if reason in RECYCLE_PENDING:
                return "unknown", reason, record
            if reason in RECYCLE_DENIALS[operation] | {"observer_read_only", "invalid_argument"} and not last.get("pending"):
                return "rejected", reason, record
    if any(r.get("success") is not True or r.get("pending") or (count and r.get("reason") != "ok") for r in rows):
        return None
    if operation == "list":
        total = last.get("total")
        page = int(args[1]) if len(args) == 2 else 1
        if (len(args) > 2 or not 1 <= page <= 48 or last.get("action") != "recycle_list_end"
                or type(total) is not int or not 0 <= total <= 576 or last.get("page") != page
                or last.get("pages") != max(1, (total + 11) // 12)):
            return None
        slots = [recycle_slot(r.get("source"), r.get("slot")) for r in rows[:-1] if r.get("action") == "recycle_list"]
        if (None in slots or len(set(slots)) != len(rows) - 1
                or len(slots) != min(12, max(0, total - 12 * (page - 1)))):
            return None
        record.update(total=total, page=page, eligibleSlots=slots)
        return "completed", "recycle_listed" if total else "recycle_empty", record
    quantity, quote = last.get("quantity"), last.get("quoteId")
    if (len(rows) != 1 or last.get("action") != operation or not isinstance(quote, str)
            or not QUOTE_ID.fullmatch(quote) or type(quantity) is not int or quantity <= 0):
        return None
    if (operation == "quote" and slot and recycle_slot(last.get("source"), last.get("slot")) == slot
            and (len(args) == 3 or int(args[3]) == quantity)
            and type(last.get("price")) is int and last["price"] > 0):
        return "completed", "recycle_quoted", {**record, "quoteId": quote, "quantity": quantity,
                                               "price": last["price"], "sold": False}
    if (operation == "sell" and args[1:] == [quote] and type(last.get("earned")) is int and last["earned"] > 0):
        return "completed", "recycle_sold", {**record, "quoteId": quote, "quantity": quantity,
                                            "earned": last["earned"], "sold": True}
    return None


def _recycle_receipt(action, receipt, args, body_id):
    native = receipt.data if isinstance(receipt.data, dict) else {}
    rid = action.request_id
    matched = (receipt.request_id == rid and receipt.verb == "command" and native.get("id", rid) == rid
               and native.get("reason") != "native_execution_interrupted")
    if matched and receipt.status != "completed":
        return receipt
    outcome = None
    lines = []
    if matched and receipt.terminal:
        try:
            text = receipt.text
            if "message" in native:
                payload = json.loads(native["message"])
                text = payload["message"] if payload.get("success") is True else ""
            echo = 'numen_command_receipt = {command = "'
            head = text.partition("stdout:\n")[0]
            if head.count(echo) == 1 and echo + action.args["line"].strip() + '",' in head:
                lines = [s for s in _stdout(text) if s]
                outcome = _recycle_outcome(args, lines, body_id)
        except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
            pass
    status, reason, record = outcome or ("unknown", "recycle_effect_unconfirmed",
                                         {"type": "MC_ARENA_ECONOMY", "action": args[0]})
    data = {"kind": "gameplay_command", "reason": reason, "receipt": record}
    text = "\n".join(lines)
    if outcome and any(s.startswith("MC_ARENA_ECONOMY ") for s in lines):
        # Do not feed serialized inventory blobs into the next model turn.
        compact = []
        for row in _records(lines, "MC_ARENA_ECONOMY"):
            if isinstance(row.get("item"), dict):
                row["item"].pop("serializedItemBase64", None)
            compact.append("MC_ARENA_ECONOMY " + json.dumps(row, ensure_ascii=False, separators=(",", ":")))
        text = "\n".join(compact)
    if status == "unknown":
        text = "回收结果待核实，只查原请求，不要重复报价或出售。"
        data.update(next_safe_read="numen_result", next_safe_args={"requestId": rid})
    elif reason == "recycle_empty":
        text = "当前背包和个人箱没有可回收装备。停止报价和重复查表，改做另一项在办任务。"
        data.update(next_safe_command=RECYCLE_NEXT)
    elif reason == "not_recyclable_or_protected":
        text = "此槽物品受保护或不可回收。不要改数量反复报价，保留物品，换一个任务。"
        data.update(next_safe_command=RECYCLE_NEXT)
    elif reason == "usage_sell_quote_id":
        text = "未出售。sell 只接受一张已核实的报价 ID，不能用物品名和数量。先从可回收列表选择装备报价。"
        data.update(next_safe_command="/mycli trade recycle list")
    elif status == "rejected":
        data.update(next_safe_command="/mycli trade recycle list")
    return ActionReceipt(request_id=rid, verb="command", status=status, terminal=status != "unknown",
                         text=text, execution_id=receipt.execution_id if matched else None, data=data)


def _records(lines: list[str], tag: str):
    for line in lines:
        if not line.startswith(tag + " "):
            continue
        try:
            value = json.loads(line[len(tag) + 1:])
        except ValueError:
            continue
        if isinstance(value, dict) and (
            (type(value.get("schemaVersion")) is int and value["schemaVersion"] == 1)
            or (tag == "MC_TRADE" and type(value.get("schema")) is int and value["schema"] == 1)
        ):
            yield value


def _travel_outcomes(lines: list[str], target: str):
    for line in lines:
        match = PUBLIC_TRAVEL_RESULT.fullmatch(line)
        if match and match[1].casefold() == target:
            status, reason = match.group(2, 3)
            yield {"pending": "accepted", "arrived": "completed", "denied": "rejected", "unknown": "unknown"}[status], {
                "type": "MC_TRAVEL", "target": target, "status": status, "reason": reason,
            }
    if not target.startswith(("personal:", "shared:")):
        return
    for row in _records(lines, "MC_WAYPOINT_RESULT"):
        point = row.get("point")
        point_target = point.get("target") if isinstance(point, dict) else None
        if row.get("action") != "teleport" or not isinstance(point_target, str) or point_target.casefold() != target:
            continue
        state, success, reason = row.get("status"), row.get("success"), row.get("reason")
        if state == "pending" and success is False and reason == "loading":
            yield "accepted", row
        elif state == "success" and success is True and reason in ("ok", "already_at_destination"):
            yield "completed", row
        elif state == "unknown" and success is False and isinstance(reason, str):
            yield "unknown", row
        elif state == "denied" and success is False and isinstance(reason, str):
            yield "rejected", row


DELIVERY_BLOCKS = frozenset({
    "public_storage_full", "public_storage_unavailable", "public_storage_full_or_unavailable",
})


def _guild_delivery_outcomes(lines: list[str]):
    for row in _records(lines, "MC_GUILD_DELIVERY"):
        reason, category = row.get("reason"), row.get("category")
        if (row.get("status") == "denied" and row.get("itemsDebited") is False
                and isinstance(reason, str) and reason in DELIVERY_BLOCKS):
            yield "rejected", row
        elif (row.get("status") == "success" and isinstance(category, str)
                and category in {"weapons", "armor", "supplies", "misc"} and isinstance(row.get("item"), str) and type(row.get("amount")) is int and row["amount"] > 0
                and isinstance(row.get("boxes"), list) and row["boxes"]):
            yield "completed", {**row, "reason": "delivered"}


def _command_outcomes(words: list[str], lines: list[str]):
    if len(words) == 2 and words[0] in {"goto", "teleport"}:
        yield from _travel_outcomes(lines, words[1].casefold())
    elif words == ["guild", "claim"]:
        yield from _guild_delivery_outcomes(lines)
    elif len(words) >= 3 and words[:2] == ["guild", "exam"] and words[2] in {"start", "submit"}:
        for row in _records(lines, "MC_GUILD_EXAM"):
            exam = row.get("examId")
            if (row.get("scope") == "self" and row.get("type") == "error" and row.get("ok") is False
                    and isinstance(row.get("reason"), str)
                    and (len(words) == 3 or exam is None or exam == words[3])):
                yield "rejected", row
    elif len(words) == 4 and words[:2] == ["dungeon", "rejoin"]:
        for row in _records(lines, "MC_SITE_DUNGEON_RESULT"):
            if (row.get("activityType") != "site_dungeon" or row.get("action") != "rejoin"
                    or row.get("id") != words[2] or (row.get("runId") or row.get("run")) != words[3]
                    or not isinstance(row.get("reason"), str)):
                continue
            state = row.get("status")
            if state == "pending":
                yield "accepted", row
            elif state == "arrived" and row.get("success") is True and row.get("changed") is True:
                yield "completed", row
            elif state == "denied" and row.get("success") is False:
                yield "rejected", row
            elif state == "unknown":
                yield "unknown", row
    elif len(words) >= 3 and words[:2] in (["dungeon", "start"], ["dungeon", "choose"]):
        operation, target = words[1:3]
        for row in _records(lines, "MC_SITE_DUNGEON_RESULT"):
            if (row.get("activityType") == "site_dungeon" and row.get("action") == operation
                    and row.get("id" if operation == "start" else "choiceToken") == target
                    and isinstance(row.get("reason"), str)):
                if row.get("success") is False and (row.get("changed") is False or row["reason"] in DUNGEON_PRECONDITIONS):
                    yield "rejected", row
                elif row.get("success") is True:
                    yield "completed", row
        if operation == "start":
            for line in lines:
                reason = LEGACY_DUNGEON_REASON.fullmatch(line)
                if reason and reason[1] in DUNGEON_PRECONDITIONS:
                    yield "rejected", {"action": operation, "id": target, "reason": reason[1]}
    elif words and words[0] == "trade":
        for row in _records(lines, "MC_TRADE"):
            if row.get("status") == "denied":
                yield "rejected", {"type": "MC_TRADE", "reason": str(row.get("reason") or "trade_denied"),
                                   "next_safe_command": "/mycli trade find 面包", **row}
            elif len(words) >= 2 and words[1] in {"buy", "sell", "find"} and row.get("type") == "offers" and row.get("total") == 0:
                yield "completed", {"type": "MC_TRADE", "reason": "trade_empty_query",
                                    "next_safe_command": "/mycli trade find 面包", **row}
        for line in lines:
            match = ECONOMY_REJECTION.fullmatch(line)
            if match:
                code = match[1]
                next_cmd = "/mycli trade recycle list" if code == "insufficient_balance" else "/mycli trade shop list"
                yield "rejected", {"type": "MC_ECONOMY", "reason": code, "next_safe_command": next_cmd}


def _contract_outcomes(words, lines, body_id):
    # The player endpoint for guild mutations returns private text, whereas
    # --json here is a query error. A successful change is not quest progress.
    verb = {"接单": "accept", "放弃": "abandon"}.get(words[1], words[1].lower())
    key = words[2].lower() if len(words) == 3 else None
    record = {"type": "guild_contract", "action": verb, "id": key, "goalCompleted": False}
    for row in _records(lines, "MC_QUERY_ERROR"):
        if (row.get("scope") == "self" and body_id and row.get("playerUuid") == body_id
                and row.get("errorCode") == "UNSUPPORTED_FORMAT"):
            yield "rejected", {**record, "reason": "unsupported_format"}
    for text in lines:
        if verb == "abandon":
            if text.startswith("已放弃「") and text.endswith(("」，本次进度清零；可重新接单。", "」。")):
                yield "completed", {**record, "reason": "contract_abandoned"}
            elif text.startswith("[active_id_mismatch] "):
                yield "rejected", {**record, "reason": "active_id_mismatch"}
            elif text.startswith("当前没有可放弃的任务；"):
                yield "rejected", {**record, "reason": "no_active_contract"}
            continue
        if text.startswith(("已接公会委托：", "已接「")) and key:
            yield "completed", {**record, "reason": "contract_accepted"}
        elif match := re.match(r"暂不能接取此委托：([a-z_]+)；", text):
            yield "rejected", {**record, "reason": match[1]}
        else:
            for prefix, reason in (
                ("已有在途委托「", "another_contract_active"), ("没有这个任务 ID；", "task_not_found"),
                ("这张委托今日已经完成", "done_today"), ("今日看板未开放", "not_offered_today"),
                ("这张远征已暂存；", "resume_original_contract"), ("用法：/mycli guild accept", "invalid_arguments"),
                ("这张远行履历已完成", "already_completed"), ("此委托需要更高的", "rank_required"),
                ("先完成所需的不同类型委托", "prior_task_categories_required"),
            ):
                if text.startswith(prefix):
                    yield "rejected", {**record, "reason": reason}


def _gameplay_command_receipt(receipt: ActionReceipt, line: str, body_id=None) -> ActionReceipt:
    words = line.split()
    if not words or words[0].casefold() not in {"/mycli", "mycli"}:
        return receipt
    lines = _stdout(receipt.text)
    target = locate_target(line)
    if target is not None:
        return team_receipt(receipt, line, target, lines, body_id)
    args = [word for word in words[1:] if word != "--json"]
    if (len(args) >= 2 and args[0].lower() in {"guild", "公会", "工会"}
            and args[1].lower() in {"accept", "abandon", "接单", "放弃"}
            and not {"--help", "--dry-run"}.intersection(args)
            and not (len(args) == 3 and village_commissions.CARD_ID.fullmatch(args[2]))):
        choices = list(_contract_outcomes(args, lines, body_id))
        if not choices:
            choices = [("unknown", {"reason": "guild_effect_unconfirmed"})]
    else:
        choices = list(_command_outcomes(args, lines))
    if len(args) == 2 and args[0] in {"goto", "teleport"}:
        # A delivered command is not an arrival. Ignore foreign-target results;
        # an explicit uncertainty also supersedes the earlier loading notice.
        uncertain = [item for item in choices if item[0] == "unknown"]
        choices = uncertain or choices or [("unknown", {"reason": "travel_receipt_missing"})]
    if not choices:
        return receipt
    terminal = [(status, row) for status, row in choices if status in {"completed", "rejected"}]
    statuses = {status for status, _ in terminal}
    status, record = (terminal or choices)[0]
    data = {"kind": "gameplay_command", "reason": record["reason"], "receipt": record}
    if isinstance(record.get("next_safe_command"), str):
        data["next_safe_command"] = record["next_safe_command"]
    output = "\n".join(lines)
    if len(statuses) > 1:
        status = "unknown"
        data = {"kind": "gameplay_command", "reason": "conflicting_server_results"}
    if status == "rejected" and record["reason"] in DELIVERY_BLOCKS:
        data["alternative_probes"] = ["numen_status", "numen_inventory", "numen_survey"]
        output += ("\nDelivery is blocked without debiting items; keep the commission and leave its slot alone. "
                   "Wait for evidence of storage availability before retrying. Choose one independent next action "
                   "this turn: check an immediate body need, or survey a reachable place and make a safe useful move. "
                   "Do not retry an exam that is blocked by the occupied slot.")
    if status in {"accepted", "unknown"}:
        data["next_safe_read"] = "numen_status" if words[1] in {"goto", "teleport"} else "numen_result"
        if words[1:3] == ["dungeon", "rejoin"]:
            data["next_safe_command"] = f"/mycli dungeon status {words[3]} --json"
        output += "\nGame effect unconfirmed. Check the original request and live state before issuing another write."
    return receipt.model_copy(update={
        "status": status, "terminal": status not in {"accepted", "unknown"}, "text": output, "data": data,
    })


def prospect_reply(action, receipt, rows):
    """One scan gate across categories. No ore means no mana cost, not instant rescan."""
    cmd = action.args["line"]
    head, sep, _ = receipt.text.replace("\r\n", "\n").partition("stdout:\n")
    echo = 'numen_command_receipt = {command = "' + cmd + '", output = {'
    if (not sep or head.count("numen_command_receipt") != 1 or echo not in head
            or receipt.text.count("stdout:\n") != 1 or "stderr:" in receipt.text
            or len(receipt.text) >= 4000 or action.request_id != receipt.request_id
            or not receipt.terminal or receipt.verb != "command" or receipt.execution_id is not None
            or (receipt.data or {}).get("id", action.request_id) != action.request_id):
        return None
    if len(rows) == 1:
        if rows[0] == "探矿术请稍等 5 秒再试。":
            return "cooldown", 5
        wait = re.fullmatch(r"探矿术冷却还剩 ([1-9]|[12][0-9]|30) 秒；等冷却结束再探测，不必连续重发命令。", rows[0])
        if wait:
            return "cooldown", int(wait[1])
        if re.fullmatch(r"周围 [1-9][0-9]? 格内未发现这种矿脉；未耗魔或冷却。先沿安全矿道换一片区域，或 /mycli cast prospect all 探测其他种类。", rows[0]):
            return "no_matching_ore", 5
    if (len(rows) == 2 and re.fullmatch(
            r"✦ 探矿术找到[\u4e00-\u9fff]{1,15}：dimension=[a-z0-9_.-]+:[a-z0-9_./-]+"
            r" X=-?\d{1,8} Y=-?\d{1,4} Z=-?\d{1,8} ore=minecraft:[a-z0-9_]{1,64}（方块坐标）。", rows[0])
            and re.fullmatch(r"范围 [1-9][0-9]? 格，挖矿等级 [0-9]{1,5}(?:，刻印工具 \+8)?；"
                             r"从你当前位置连向矿块的粒子引导线持续 [1-9][0-9]? 秒；消耗 6 魔力，冷却 30 秒。", rows[1])):
        return "ore_located", 30
    return None


def gameplay_receipt(action: BodyAction, receipt: ActionReceipt, body_id=None) -> ActionReceipt:
    """Project an effect only from its original player command transcript.

    An absent, asynchronous or ambiguous cast result remains unknown,
    even when Numen successfully ran the player command. The original
    body request still owns any eventual receipt.
    """
    if action.verb == "command" and (recycle := recycle_args(action.args.get("line", ""))):
        return _recycle_receipt(action, receipt, recycle, body_id)
    if team_travel(action):
        data = receipt.data if isinstance(receipt.data, dict) else {}
        if (receipt.request_id != action.request_id or data.get("id", action.request_id) != action.request_id
                or data.get("reason") == "native_execution_interrupted"
                or (data.get("adventure") or {}).get("effect") == "unverified"):
            return unconfirmed(action.request_id, action.verb)
    if action.verb != "command" or receipt.status != "completed":
        return receipt
    line = action.args.get("line")
    if isinstance(line, str) and "journal submit " in line:
        from journal_guide import refusal
        if denied := refusal(action, receipt, body_id):
            return denied
    if isinstance(line, str) and PROSPECT.fullmatch(line):
        rows = [row for row in _stdout(receipt.text) if row]
        if outcome := prospect_reply(action, receipt, rows):
            reason, wait = outcome
            success = reason == "ore_located"
            hint = "已有坐标，先按当前位置和保护规则核实矿道。" if success else "本次没耗魔，先走到安全位置。"
            return receipt.model_copy(update={
                "status": "completed" if success else "rejected", "terminal": True,
                "text": f"{hint}各矿种共用间隔，{wait} 秒内不要再探。\n" + "\n".join(rows),
                "data": {"kind": "prospect_scan", "skillId": "prospect", "reason": reason,
                         "effectsApplied": success, "waitSeconds": wait},
                "retry_after_ms": 1000 * wait,
            })
    command = CAST_LINE.fullmatch(line) if isinstance(line, str) else None
    if not command:
        return _gameplay_command_receipt(receipt, line, body_id) if isinstance(line, str) else receipt
    skill = command[1]
    lines = [row for row in _stdout(receipt.text) if row]
    records = [record for row in lines if (record := _cast_record(row, skill) or _cast_refusal(row, skill)) is not None]
    # A bare localised message is a receipt only if it is the sole line
    # captured by this exact command. Never trust a partial/conflicting row.
    plain = any(r["type"] in {"legacy_selfheal", "legacy_food", "cast_refusal"} for r in records)
    if (receipt.request_id != action.request_id or not receipt.terminal
            or (isinstance(receipt.data, dict) and receipt.data.get("id", action.request_id) != action.request_id)
            or plain and (len(lines) != 1 or len(receipt.text) >= 4000
                          or receipt.text.count("stdout:\n") != 1 or "stderr:" in receipt.text)):
        records = []
    if records and len({record["success"] for record in records}) == 1:
        record = records[0]
        if record["success"]:
            status = "completed"
        elif all(
            row.get("outcome") != "unknown" and row.get("saveState") != "unverified"
            and (row["type"] == "MC_PROFESSION_RESULT" or row.get("changed") is False
                 or row.get("outcome") in {"not_executed", "rolled_back"})
            for row in records
        ):
            status = "rejected"
        else:
            status = "unknown"
        if status != "unknown":
            data = {"kind": "cast", "skillId": skill, "receipt": record}
            if record["type"] == "cast_refusal":
                data.update(reason=record["reason"], effectsApplied=False, next_safe_read="numen_status")
            return receipt.model_copy(update={
                "status": status, "terminal": True, "data": data,
                "retry_after_ms": 1000 * record["waitSeconds"] if record["type"] == "cast_refusal"
                                  and record["reason"] == "cooldown" else None,
            })
    return receipt.model_copy(update={
        "status": "unknown", "terminal": False,
        "text": "Cast outcome unconfirmed. Query the original request and read the live state.",
        "data": {"kind": "cast", "skillId": skill, "reason": "cast_effect_unconfirmed",
                 "next_safe_read": "numen_status", "records": records, "originalReceipt": receipt.data},
    })


def _entry_display(action, view, full, entry):
    """Project the original command once per read. An offer never proves arrival."""
    site = entry[1]
    inspect = f"/mycli dungeon status {site} --json"
    result = {"kind": "gameplay_command", "id": site, "arrivalVerified": False, "next_safe_command": inspect}
    text = f"命令已送达，尚未确认到达首室。查 {inspect}，不要重复传送。"
    status = view["status"]  # native command delivery, including async passage
    command = structured_command(action).args["line"]
    head = full.partition("\nstdout:\n")[0]
    lines = _stdout(full)
    tag = "MC_SITE_DUNGEON_RESULT"
    records = list(_records(lines, tag))
    if (view.get("request_id") == action.request_id
            and f'numen_command_receipt = {{command = "{command}",' in head
            and sum(row.startswith(tag + " ") for row in lines) == len(records) == 1
            and (row := records[0]).get("id") == site and row.get("activityType") == "site_dungeon"
            and row.get("action") == "enter"):
        reason = row.get("reason")
        if row.get("success") is False and isinstance(reason, str) and re.fullmatch("[a-z0-9_]{1,64}", reason):
            status = "rejected"
            result["reason"] = reason
            text = f"未入场（{reason}）。查 {inspect}。"
            if reason == "confirmation_required":
                offer = row.get("nextCommand")
                match = ENTRY_LINE.fullmatch(offer) if isinstance(offer, str) else None
                expires = row.get("expiresAt")
                now = time.time_ns() // 1_000_000
                if (row.get("requiresConfirmation") is True and match and match[1] == site
                        and match[2] and match[2] == row.get("confirmationId")
                        and offer == f"/mycli dungeon enter {site} --confirm {match[2]}"
                        and type(expires) is int and now < expires <= now + 45_000):
                    warnings = row.get("equipmentWarnings")
                    result.update(requiresConfirmation=True, nextCommand=offer, expiresAt=expires,
                                  equipmentWarnings=warnings if isinstance(warnings, list) else [])
                    text = (f"尚未入场。先看装备缺项，可先补给。若决定按当前名单冒险入场，在本次有效期内用 {offer}。"
                            "不要另猜确认命令。")
                else:
                    text = f"未入场。确认信息已失效或不完整，先查 {inspect}。"
        elif (row.get("success") is True and reason == "success" and isinstance(row.get("world"), str)
              and row["world"] and isinstance(row.get("position"), list) and len(row["position"]) == 3
              and all(type(n) is int for n in row["position"])):
            result.update(arrivalVerified=True, reason=reason, world=row["world"], position=row["position"])
            text = f"已到首室。查 {inspect} 确认场次与难度。"
    return {**view, "status": status, "text": text, "data": result}


def command_display(action: BodyAction, view: dict, body_id=None) -> dict:
    """Show the command output once. The journal retains the native transcript."""
    data = view.get("data")
    if (action.verb == "command" and view.get("status") == "completed"
            and not (isinstance(data, dict) and data.get("kind") == "gameplay_command")
            and recycle_args(action.args.get("line", ""))):
        return gameplay_receipt(action, ActionReceipt.model_validate(view), body_id).model_dump(mode="json")
    if (action.verb != "command" or view.get("status") != "completed" or not isinstance(data, dict)
            or data.keys() - {"id", "state", "message"} or data.get("id") != action.request_id):
        return view
    try:
        native = json.loads(data["message"])
    except (KeyError, TypeError, ValueError):
        return view
    if not isinstance(native, dict) or native.get("success") is not True or not isinstance(native.get("message"), str):
        return view
    full = native["message"].replace("\r\n", "\n")
    entry = ENTRY_LINE.fullmatch(action.args.get("line", ""))
    if entry:
        return _entry_display(action, view, full, entry)
    _, found, output = full.partition("\nstdout:\n")
    output = output.partition("\nstderr:\n")[0].strip()
    if not found or not output:
        return view
    line = action.args.get("line")
    if isinstance(line, str):
        # Old terminal rows can mean that command delivery completed while the effect did not.
        original = ActionReceipt.model_validate(view).model_copy(update={"text": full})
        projected = _gameplay_command_receipt(original, line, body_id)
        if projected is not original:
            return projected.model_dump(mode="json")
    return {**view, "text": output, "data": {key: value for key, value in data.items() if key != "message"}}


CRAFT = "craft"
CRAFT_MAX_COUNT = 64
CRAFT_SCHEMA = {
    "type": "object",
    "properties": {
        "recipeId": {"type": "string", "pattern": "^[a-z0-9_.-]+:[a-z0-9_./-]+$",
                     "maxLength": 128, "description": "Exact namespaced server recipe ID."},
        "count": {"type": "integer", "minimum": 1, "maximum": CRAFT_MAX_COUNT,
                  "description": "Desired finished item count. Minecraft recipes can round to a whole batch."},
        "useNearbyTable": {"type": "boolean", "description": "With empty hands, use a visible existing table within reach if the recipe needs 3x3."},
    },
    "required": ["recipeId", "count"],
    "additionalProperties": False,
}
_CRAFT_RESULT = re.compile(r"QD_CRAFT ([a-z0-9_.-]+:[a-z0-9_./-]+) (\d+) (\d+) (\d+) ([01])")
_CRAFT_REASONS = {
    "grid_and_cursor_must_be_empty": "Put the cursor stack into a free inventory slot and return any crafting ingredients to your pack before crafting. If your pack is full, leave the items where they are.",
    "crafting_grid_required": 'Read numen_container {"operation":"status"}. If canClose is true, call numen_container {"operation":"close","expectedMenu":"<menu from status>"}. Then open an empty crafting grid or use useNearbyTable:true beside a visible crafting table.',
    **{key: NEEDS[key] for key in ("crafting_table_requires_empty_hands", "crafting_table_not_reachable",
                                    "crafting_table_not_opened")},
}
_CRAFT_REJECT = re.compile(r"QD_CRAFT_REJECT (" + "|".join(_CRAFT_REASONS) + r")")


def _craft_parameters(args: dict) -> tuple[str, int]:
    recipe, count = args.get("recipeId"), args.get("count")
    if (set(args) - {"recipeId", "count", "useNearbyTable"}
            or type(args.get("useNearbyTable", False)) is not bool or not isinstance(recipe, str)
            or not 3 <= len(recipe) <= 128 or ":" not in recipe or not ITEM.fullmatch(recipe)
            or type(count) is not int or not 1 <= count <= CRAFT_MAX_COUNT):
        raise ArgumentError("craft_requires_namespaced_recipeId_and_count_1_to_64")
    return recipe, count


def _craft_code(recipe: str, count: int, *, close_after: bool = False, use_nearby_table: bool = False) -> str:
    return program("craft", {"recipe": recipe, "count": count, "close_after": close_after,
                              "use_nearby_table": use_nearby_table})


# Extract a *diagnosis*, never a count of consumed materials or permission to retry.
# Match only the native failure envelope for the submitted recipe, not chat text
# or errors in arbitrary Lua. Keep the original transport evidence for audits.
_CRAFT_SHORTAGE = re.compile(
    r"The script stopped at line [0-9]+ after [0-9]+ calls?: numen_hosted\.inv\.craft: "
    r"no_material [—-] not enough materials for ([a-z0-9_]{1,80}) [—-] missing: "
    r"([1-9][0-9]{0,3})x ([a-z0-9_]{1,80})(\(any\))? \(have ([0-9]{1,4})\)"
)


def _shortage(result: PortResult, recipe: str, requested: int) -> PortResult | None:
    match = _CRAFT_SHORTAGE.fullmatch(native_failure(result))
    if not match or "minecraft:" + match[1] != recipe:
        return None
    shortage = {"ingredient": match[3], "anyVariant": bool(match[4]),
                "needed": int(match[2]), "available": int(match[5])}
    if shortage["available"] >= shortage["needed"]:
        return None
    return replace(result, data={**result.data, "kind": CRAFT, "recipeId": recipe, "requested": requested,
                                 "reason": "no_material", "shortage": shortage,
                                 "nextCheck": "先核实背包和缺料；可用现有原料另做前置材料，缺料未变时勿重复提交。"})


def _craft_receipt(result: PortResult, recipe: str, requested: int) -> PortResult:
    if missing := _shortage(result, recipe, requested):
        return missing
    if result.status != "completed":
        return diagnose(result, recipe=recipe, count=requested)
    rows = _stdout(result.text)
    rejects = [m[1] for row in rows if (m := _CRAFT_REJECT.fullmatch(row))]
    records = [m.groups() for row in rows if (m := _CRAFT_RESULT.fullmatch(row))]
    details = {"kind": CRAFT, "recipeId": recipe, "requested": requested}
    if len(rejects) == 1 and not records:
        reason = rejects[0]
        if reason in NEEDS:
            details.update(nextCheck=NEEDS[reason], next_safe_read="numen_survey")
        return replace(result, status="rejected", text=_CRAFT_REASONS[reason],
                       data={**details, "reason": reason, "crafted": 0, "remaining": requested})
    if len(records) == 1 and not rejects and records[0][0] == recipe:
        _, count, crafted, carrying, more = records[0]
        if int(count) == requested and 0 < int(crafted) <= min(4096, int(carrying)):
            produced = int(crafted)
            remaining = max(0, requested - produced)
            cleanup_unconfirmed = "QD_CRAFT_NOTE table_cleanup_unconfirmed" in rows
            cleanup_hint = " Check the window before starting another inventory action." if cleanup_unconfirmed else ""
            return replace(result, text=f"Crafted {produced} items in the open grid.{cleanup_hint}", data={
                **details, "crafted": produced, "carrying": int(carrying), "more": more == "1",
                "remaining": remaining, "goalStatus": "partial" if remaining else "complete",
                **({"tableCleanupUnconfirmed": True} if cleanup_unconfirmed else {}),
            })
    return replace(result, status="unknown", text="Craft outcome unconfirmed. Query the original request.",
                   data={**details, "reason": "craft_effect_unconfirmed", "next_safe_read": "numen_inventory"})


def _hostile_lua(args):
    """Select from the first eight hostiles with native line of sight at dispatch.

    scan.entities is distance ordered and can list entities behind a tree.
    Sight and attack refer to the same entity within one normal native call.
    No locations, labels or hidden entities are exported from the scan.
    """
    radius = args.get("radius", 16)
    if (set(args) - {"target", "radius"} or args.get("target", "hostile") != "hostile"
            or type(radius) not in (int, float) or not 1 <= radius <= 32 or not math.isfinite(radius)):
        raise ArgumentError("expected a hostile scan with radius 1..32")
    return ('local n=numen_hosted; local nearby=n.scan.entities("hostile",{radius=' + str(radius) + '}); '
            'if #nearby==0 then print("QD_NUMEN_ATTACK no_target") return end; '
            'for i,e in ipairs(nearby) do if i>8 then break end; '
            'if n.scan.sight(e).visible==true then n.fight.attack(e); return end end; '
            'print("QD_NUMEN_ATTACK no_clear_sight")')


def hostile_fingerprints(args):
    """Verify the two reviewed launch formats. The older one is never executed."""
    current = _hostile_lua(args)
    radius = args.get("radius", 16)
    previous = (f'local e=numen_hosted.scan.entities("hostile",{{radius={radius}}})[1]; '
                "if not e then print('QD_NUMEN_ATTACK no_target') return end; numen_hosted.fight.attack(e)")
    return {hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
            for code in (current, previous)}


def measured_hostile(raw: PortResult) -> PortResult:
    """Only a terminal, unambiguous scan result proves that the attack never ran."""
    if raw.status != "completed" or "QD_NUMEN_ATTACK" not in raw.text:
        return raw
    output = raw.text.replace("\r\n", "\n").strip()
    # The old body adapter also persisted bare no_target in its local journal.
    head, separator, message = ("\n" + output).partition("\nstdout:\n")
    marker = message if separator and "QD_NUMEN_ATTACK" not in head and "stderr:" not in head else output
    if marker == "QD_NUMEN_ATTACK no_target":
        return measured_attack(raw)
    if marker == "QD_NUMEN_ATTACK no_clear_sight":
        return replace(raw, status="failed",
                       text="这次视线受阻，没发起攻击。先看周围地形，在本场范围内沿开阔侧面换位。"
                            "能看清敌人再动手。不要挖墙、改搜索半径重试或重复查询旧攻击。",
                       data={"reason": "attack_line_obstructed", "effectsApplied": False,
                             "next_safe_read": "numen_survey", "retryWithoutNewEvidence": False})
    return replace(raw, status="failed", text="攻击回执不一致。先核实周围情况和本场进度，保留原请求。",
                   data={"reason": "attack_result_conflict", "next_safe_read": "numen_survey",
                         "retryWithoutNewEvidence": False})


class CraftingNumenBody(NumenBody):
    """Adapt bounded crafting and consumable use through the existing driver."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.workshop = Workshop()
        self._crafts: OrderedDict[str, tuple[str, int]] = OrderedDict()

    def capabilities(self) -> Capabilities:
        caps = super().capabilities()
        if caps.transport != "numen-hosted-mcp" or not caps.supports("inventory"):
            return caps
        caps.native_actions.append(NativeAction(
            name=CRAFT, input_schema=CRAFT_SCHEMA,
            description="Craft one bounded batch by recipe ID. Set useNearbyTable:true to open an existing table within reach for a 3x3 recipe.",
        ))
        return caps

    def _remember_craft(self, request_id: str, parameters: tuple[str, int]) -> None:
        self._crafts[request_id] = parameters
        self._crafts.move_to_end(request_id)
        if len(self._crafts) > 256:
            self._crafts.popitem(last=False)

    async def _do_act(self, action: BodyAction, request_id: str) -> ActionReceipt:
        if (action.verb == "attack" and action.name is None and self.port.transport == "numen-hosted-mcp"
                and action.args.get("target", "hostile") == "hostile"):
            result = measured_hostile(await self.port.call("lua", {"code": _hostile_lua(action.args)}, request_id))
        elif action.verb == "use_item" and action.args.get("item") == GOLDEN_APPLE:
            if set(action.args) != {"item"} or GOLDEN_APPLE not in self.item_use_ids:
                raise ArgumentError("Choose one reviewed item offered by this body's use_item catalogue")
            self._remember_item_use(request_id, GOLDEN_APPLE)
            result = _golden_apple_receipt(await self.port.call("lua", {"code": program("eat_golden_apple", {})}, request_id))
        elif action.verb == "native" and action.name == CRAFT:
            recipe, requested = _craft_parameters(action.args)
            self._remember_craft(request_id, (recipe, requested))
            code = _craft_code(recipe, requested, use_nearby_table=action.args.get("useNearbyTable", False))
            raw = await self.port.call("lua", {"code": code}, request_id)
            result = _craft_receipt(raw, recipe, requested)
            self.workshop.note(result)
        else:
            return await super()._do_act(action, request_id)
        receipt = self.receipt(request_id, action.verb, result.status, result.text[:4000],
                               execution_id=result.execution_id, data=result.data)
        if receipt.terminal:
            self.emit("action_result", result.text[:500], request_id=request_id, status=result.status,
                      data={"verb": action.verb})
        return receipt

    def restore_request(self, action: BodyAction) -> None:
        super().restore_request(action)
        if action.verb == "native" and action.name == CRAFT:
            self._remember_craft(action.request_id, _craft_parameters(action.args))

    async def _do_result(self, request_id: str, previous: ActionReceipt) -> ActionReceipt:
        parameters = self._crafts.get(request_id)
        golden_apple = previous.verb == "use_item" and self._item_uses.get(request_id) == GOLDEN_APPLE
        if previous.verb == "attack" and self.port.transport == "numen-hosted-mcp":
            raw = await self.port.result(request_id)
            if raw is None or raw.status == "accepted" or (raw.status == previous.status == "unknown"):
                return previous
            measured = measured_hostile(raw)
            return self.settle(request_id, measured.status, measured.text[:4000], measured.data) or previous
        if parameters is None and not golden_apple:
            return await super()._do_result(request_id, previous)
        raw = await self.port.result(request_id)
        if raw is None:
            return previous
        result = _golden_apple_receipt(raw) if golden_apple else _craft_receipt(raw, *parameters)
        if result.status in {"unknown", "accepted"}:
            return previous
        return self.settle(request_id, result.status, result.text[:4000], result.data) or previous
