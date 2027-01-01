"""Bridge a fenced Cortico action to its own durable server travel receipt."""
from __future__ import annotations

import math
import re
from unicodedata import normalize
from uuid import NAMESPACE_URL, uuid4, uuid5

from agent_mc_harness.models import ActionReceipt, BodyAction
from gameplay import _records, _stdout


TARGET_ALIASES = {"公会": "guild", "工会": "guild", "试炼场": "arena"}
NON_DESTINATIONS = {"list", "help", "overworld", "minecraft:overworld"}


def _goto_argument(action: BodyAction) -> str | None:
    if action.verb != "command":
        return None
    line = action.args.get("line")
    if not isinstance(line, str):
        return None
    words = line.split()
    if words and words[-1].casefold() == "--json":
        words.pop()
    if (len(words) != 3 or words[0].casefold() not in {"/mycli", "mycli"}
            or words[1].casefold() not in {"goto", "teleport", "传送"}):
        return None
    return words[2]


def travel_target(action: BodyAction) -> str | None:
    target = _goto_argument(action)
    if target is None or target.startswith("-") or target.casefold() == "result":
        return None
    return TARGET_ALIASES.get(target, target)


def _denial_guidance(target: str, reason: str) -> tuple[str, str]:
    """Offer a read only. Never execute a suggested command from a receipt."""
    if reason == "in_activity":
        return "/mycli status", "先核实当前活动，按本场规则完成或正常离场。"
    if reason in {"not_enough_mana", "insufficient_mana", "spectator_or_dead", "not_standing", "busy", "cooldown"}:
        return "/mycli status", "先核对角色状态，条件改变前不要重试。"
    if reason == "protected_exit":
        return "/mycli land here", "先核对当前位置的离场限制。"
    scope = normalize("NFKC", target).lower().partition(":")[0]
    command = {"personal": "/mycli waypoint list", "shared": "/mycli waypoint shared",
               "landmark": "/mycli landmark list"}.get(scope, "/mycli waypoint")
    if reason in {"unsafe_landing", "unsafe_height", "unsafe_destination", "protected_entry", "activity_area"}:
        return command, "原落点受阻或不允许进入，另选安全入口，不要挖开落点。"
    return command, "从目录核实可用地点和完整目标名，不要原样重试。"


def invalid_destination(action: BodyAction, target: str | None) -> ActionReceipt | None:
    # Check help switches here, not in travel_target: a pre-upgrade untracked
    # command must never acquire a derived server ticket when it is read back.
    candidate = target if target is not None else _goto_argument(action)
    if candidate is None:
        return None
    normalized = normalize("NFKC", candidate).casefold()
    if normalized not in NON_DESTINATIONS and normalized not in {"--help", "-h"}:
        return None
    target = candidate
    command = "/mycli waypoint"
    return ActionReceipt(
        request_id=action.request_id, verb=action.verb, status="rejected", terminal=True,
        text=f"未发送传送请求。{target} 不是地点名。用 {command} 只读查询可用地点。",
        data={"kind": "travel_input_gate", "reason": "unknown_destination", "target": target,
              "dispatchSkipped": True, "next_safe_command": command,
              "next_safe_read": "numen_command", "next_safe_args": {"line": command}},
    )


def server_request_id(body_id: str, action: BodyAction) -> str:
    return str(uuid5(NAMESPACE_URL, f"qiandengji/numen/travel/{body_id}/{action.request_id}"))


def tracked_command(body_id: str, action: BodyAction) -> BodyAction:
    target = travel_target(action)
    if target is None:
        raise ValueError("not_a_tracked_travel_action")
    line = f"/mycli goto {target} --request-id {server_request_id(body_id, action)} --json"
    return action.model_copy(update={"args": {"line": line}})


def project_travel(body_id: str, action: BodyAction, native: ActionReceipt) -> ActionReceipt:
    if refusal := blocked_before_dispatch(body_id, action, native):
        return refusal
    server_id = server_request_id(body_id, action)
    target = travel_target(action)
    canonical_target = normalize("NFKC", target or "").lower()
    canonical_target = TARGET_ALIASES.get(canonical_target, canonical_target)
    rows = [
        row for row in _records(_stdout(native.text), "MC_TRAVEL_REQUEST")
        if row.get("requestId") == server_id
        and (isinstance(row.get("target"), str) and row["target"] == canonical_target
             or row.get("target") is None and row.get("status") == "unknown")
        and isinstance(row.get("reason"), str)
    ]
    result = rows[-1] if rows else {}
    state = result.get("status")
    if state == "arrived" and isinstance(result.get("arrival"), dict) and result.get("terminal") is True:
        status = "completed"
    elif state == "denied" and result.get("terminal") is True:
        status = "rejected"
    elif state == "pending" and result.get("terminal") is False:
        status = "accepted"
    else:
        status = "unknown"
    terminal = status in {"completed", "rejected"}
    reason = result.get("reason", "travel_result_unconfirmed")
    text = f"Travel {status} for {target}: {reason}."
    data = {"kind": "tracked_travel", "serverRequestId": server_id, "target": target, "reason": reason, "receipt": result}
    if not terminal:
        if status == "unknown" and reason == "request_not_found":
            text += " 服务器暂查不到原单，不能据此判定抵达或失败。保留原编号，先做无关的事，不要轮询或重发。"
        else:
            text += f' Check this travel with numen_result {{"requestId":"{action.request_id}"}}.'
        data.update(next_safe_read="numen_result", next_safe_args={"requestId": action.request_id})
    elif status == "rejected":
        command, guidance = _denial_guidance(canonical_target, reason)
        text += f" {guidance}只读查询 {command}。"
        data.update(next_safe_command=command, next_safe_read="numen_command", next_safe_args={"line": command})
    return ActionReceipt(request_id=action.request_id, verb="command", status=status, terminal=terminal, text=text, data=data)


def skipped_travel(action, original_id, previous, retry_after_ms, *, team=False):
    target = travel_target(action)
    settled = previous is not None and previous.terminal and previous.status in {"completed", "rejected"}
    if team and retry_after_ms is not None:
        reason = "cooldown"
        text = ("队友传送共用冷却，本次没传送。冷却结束不代表需要再传。已经会合就一起活动，未会合可先做别的事。"
                "不要反复传送、查人、倒计时或重复喊话。")
    elif retry_after_ms is not None:
        reason = "same_goal_recently_attempted"
        text = "This request did not move you. The same destination was just attempted. Check your position and wait for the cooldown."
    elif settled:
        reason = "previous_request_reconciled"
        text = "This request did not move you. The previous travel receipt is historical. Check your current position."
    else:
        reason = "same_goal_has_unconfirmed_outcome"
        text = f'This request did not move you. Check the previous travel with numen_result {{"requestId":"{original_id}"}}.'
    previous_data = previous.data if previous and isinstance(previous.data, dict) else {}
    data = {"kind": "tracked_travel_gate", "target": target, "reason": reason, "dispatchSkipped": True,
            "previousRequestId": original_id, "previousStatus": previous.status if previous else "unknown",
            "previousReceipt": previous_data.get("receipt"), "nextSafeRead": "numen_status" if settled else "numen_result",
            "nextSafeArgs": {} if settled else {"requestId": original_id}}
    if (not settled and previous and previous.request_id == original_id and previous.status == "unknown"
            and previous_data.get("kind") == "tracked_travel" and previous_data.get("reason") == "request_not_found"):
        text = "本次未传送。上次原单暂查不到，不能认定成功或失败。保留原编号，等新证据再核对，先做无关的事。"
    if settled and previous.status == "rejected" and not team and target:
        command, guidance = _denial_guidance(target, previous_data.get("reason", ""))
        text = f"本次未发送，上次传送已被拒绝。{guidance}只读查询 {command}。"
        data.update(nextSafeRead="numen_command", nextSafeArgs={"line": command}, nextCommand=command)
    return ActionReceipt(request_id=action.request_id, verb=action.verb, status="blocked_by_safety", terminal=True,
                         text=text, data=data, retry_after_ms=retry_after_ms)


def pending_head(journal, body_id, attempts, *, port=None):
    """A confirmed stop may follow the trip. Never look across an unrelated dispatch."""
    stops = []
    for rid, verb in journal.db.execute(
            "SELECT id,json_extract(action,'$.verb') FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 5",
            (body_id,)):
        if verb != "stop":
            break
        if port is None or port.body != body_id or port.action_journal is not journal:
            return None
        from fenced_walk import confirmed_stop
        proof = confirmed_stop(port, rid)
        if not proof:
            return None
        stops.append((rid, proof))
    else:
        return None
    return _pending(journal, body_id, attempts, rid, tuple(stops))


def recent_pending(journal, body_id, attempts, now):
    """On reattach only, recover one recent trip even if other work has since finished.

    This is a historical lookup, never a claim about the current position.
    A newer pending action or a change of head defers the read.
    """
    head = journal.db.execute("SELECT id FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 1",
                              (body_id,)).fetchone()
    if not head:
        return None
    latest = journal.receipt(body_id, head[0])
    if (not latest or latest.request_id != head[0] or latest.verb == "stop" or not latest.terminal
            or latest.status not in ("completed", "failed", "rejected", "cancelled")):
        return None
    row = journal.db.execute(
        "SELECT d.id FROM cortico_goal_attempts g JOIN dispatch d ON g.body=d.body AND g.request=d.id "
        "WHERE g.body=? AND g.goal LIKE 'travel:%' AND g.started BETWEEN ? AND ? "
        "AND json_extract(d.receipt,'$.data.kind')='tracked_travel' "
        "AND json_extract(d.receipt,'$.status')='accepted' ORDER BY g.started DESC LIMIT 1",
        (body_id, now - 3600, now)).fetchone()
    if row:
        return _pending(journal, body_id, attempts, row[0], (head[0], latest))


def _pending(journal, body_id, attempts, rid, context):
    prior = journal.receipt(body_id, rid)
    if (not prior or prior.verb != "command" or prior.request_id != rid or prior.terminal
            or prior.status != "accepted" or not isinstance(prior.data, dict)
            or prior.data.get("kind") != "tracked_travel"):
        return None
    action = journal.action(body_id, rid)
    if not action or action.request_id != rid or action.name is not None:
        return None
    target = travel_target(action)
    if not target or prior.data.get("target") != target:
        return None
    attempt = attempts.original("travel:" + target.casefold())
    original_id = server_request_id(body_id, action)
    record = prior.data.get("receipt")
    canonical = normalize("NFKC", target).lower()
    if (not attempt or attempt[0] != rid or prior.data.get("serverRequestId") != original_id
            or not isinstance(record, dict) or type(record.get("schemaVersion")) is not int
            or record["schemaVersion"] != 1 or record.get("requestId") != original_id
            or record.get("target") != TARGET_ALIASES.get(canonical, canonical)
            or record.get("status") != "pending" or record.get("terminal") is not False):
        return None
    return action, prior, context


def verified_travel_result(native, query, result):
    """Require one complete reply to this read. Location alone never proves a trip."""
    if (native.request_id != query.request_id or native.verb != "command"
            or not native.terminal or native.status != "completed" or not result.terminal):
        return False
    rows = [line for line in _stdout(native.text) if line.startswith("MC_TRAVEL_REQUEST ")]
    if len(rows) != 1:
        return False
    row = result.data["receipt"]
    mana = row.get("spentMana")
    if type(mana) is not int or mana < 0:
        return False
    if result.status == "rejected":
        return mana == 0 and row.get("arrival") is None
    arrival = row.get("arrival")
    return (result.status == "completed" and isinstance(arrival, dict)
            and isinstance(arrival.get("dimension"), str)
            and re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", arrival["dimension"]) is not None
            and all(type(arrival.get(k)) in (float, int) and math.isfinite(arrival[k]) for k in "xyz"))


async def read_travel(body, body_id: str, action: BodyAction, *, strict=False) -> ActionReceipt | None:
    command = BodyAction(verb="command", request_id="qr_" + uuid4().hex,
                         args={"line": f"/mycli goto result {server_request_id(body_id, action)} --json"})
    native = await body.act(command)
    result = project_travel(body_id, action, native)
    if strict and not verified_travel_result(native, command, result):
        return None
    return result


# Trial defeat can prevent the command before adding a travel request to
# the server journal. Never use a chat line, expiry, position, another
# request's refusal or a bare "request_not_found" as proof of this.
_DOWNED = ("你是倒地、尚未死亡，背包装备没有掉落；不能移动、攻击或施法。"
           "队友在4格内停留10秒，或清完本层/本室即可复活；全队倒下才撤离。")
_DENIED = "MC_TRIAL_RESCUE status=denied reason=downed radius=4 seconds=10"


def blocked_before_dispatch(body_id, action, native):
    target = travel_target(action)
    if (not target or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,96}", target)
            or native.request_id != action.request_id or native.verb != "command"
            or native.status != "completed" or not native.terminal or native.execution_id is not None
            or not isinstance(native.text, str) or len(native.text) >= 4000
            or (native.data or {}).get("id", action.request_id) != action.request_id):
        return None
    command = tracked_command(body_id, action).args["line"]
    reply = ('returned: {numen_command_receipt = {command = "' + command
             + '", output = {"' + _DOWNED + '", "' + _DENIED + '"}, result = 1}}\n'
             + 'stdout:\n' + _DOWNED + '\n' + _DENIED)
    header, sep, body = native.text.replace("\r\n", "\n").partition("\n")
    if (not sep or not re.fullmatch(r"ok · 1 call · [0-9]{1,4}(?:\.[0-9]{1,3})? s", header)
            or body.removesuffix("\n") != reply):
        return None
    return ActionReceipt(
        request_id=action.request_id, verb="command", status="rejected", terminal=True,
        text="发出这次请求时角色倒地，传送未执行。先核实当前状态，若仍倒地请等救援。",
        data={"kind": "tracked_travel", "serverRequestId": server_request_id(body_id, action),
              "target": target, "reason": "downed", "effectsApplied": False,
              "source": "original_native_command", "next_safe_read": "numen_status",
              "receipt": {"type": "MC_TRIAL_RESCUE", "status": "denied", "reason": "downed"}},
    )


def _prior_downed(port, attempts, goal, rid):
    from gameplay import command_transcript
    journal, actor = attempts.journal, attempts.body_id
    if (port.body != actor or port.cfg["bodyId"] != actor or port.ledger.body != actor
            or port.action_journal is not journal):
        return None
    prior, action = journal.receipt(actor, rid), journal.action(actor, rid)
    if (not prior or prior.terminal or prior.status != "unknown" or prior.request_id != rid
            or prior.verb != "command" or prior.execution_id is not None
            or not action or action.request_id != rid or action.name is not None
            or set(action.args) != {"line"} or not (target := travel_target(action))
            or goal != "travel:" + target.casefold()):
        return None
    sid = server_request_id(actor, action)
    data = prior.data or {}
    record = data.get("receipt") or {}
    if (data.get("kind") != "tracked_travel" or data.get("serverRequestId") != sid
            or data.get("target") != target or data.get("reason") != "request_not_found"
            or type(record.get("schemaVersion")) is not int or record["schemaVersion"] != 1
            or record.get("requestId") != sid or record.get("target") is not None
            or record.get("reason") != "request_not_found" or record.get("status") != "unknown"
            or record.get("terminal") is not False or "arrival" in record or "spentMana" in record):
        return None
    text = command_transcript(port, tracked_command(actor, action))
    if not text:
        return None
    native = ActionReceipt(request_id=rid, verb="command", status="completed", terminal=True, text=text)
    denied = blocked_before_dispatch(actor, action, native)
    if denied:
        return denied.model_copy(update={"data": {**denied.data, "previousReason": "request_not_found"}})
    return None


def reconcile_downed_travel(port, attempts):
    import sqlite3
    from fenced_walk import lease
    journal, actor = attempts.journal, attempts.body_id
    changed = 0
    try:
        fence = lease(port)
        if not fence:
            return 0
        pending = journal.db.execute(
            "SELECT g.goal,g.request FROM cortico_goal_attempts g JOIN dispatch d "
            "ON g.body=d.body AND g.request=d.id WHERE g.body=? AND g.goal LIKE 'travel:%' "
            "AND json_extract(d.receipt,'$.data.reason')='request_not_found'", (actor,)).fetchall()
        for goal, rid in pending:
            try:
                proof = _prior_downed(port, attempts, goal, rid)
                if (proof and lease(port) == fence and attempts.original(goal)[0] == rid
                        and proof == _prior_downed(port, attempts, goal, rid)):
                    journal.settle(actor, proof)
                    changed += 1
            except (AttributeError, KeyError, ValueError, TypeError):
                continue
    except (RuntimeError, sqlite3.Error, AttributeError, OSError):
        return changed
    return changed
