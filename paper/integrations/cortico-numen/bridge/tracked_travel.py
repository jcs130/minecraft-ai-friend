"""Bridge a fenced Cortico action to its own durable server travel receipt."""
from __future__ import annotations

import math
import re
from unicodedata import normalize
from uuid import NAMESPACE_URL, uuid4, uuid5

from agent_mc_harness.models import ActionReceipt, BodyAction
from gameplay import _records, _stdout


TARGET_ALIASES = {"公会": "guild", "工会": "guild", "试炼场": "arena"}


def travel_target(action: BodyAction) -> str | None:
    if action.verb != "command":
        return None
    line = action.args.get("line")
    if not isinstance(line, str):
        return None
    words = line.split()
    if words[-1:] == ["--json"]:
        words.pop()
    if (len(words) != 3 or words[0].casefold() not in {"/mycli", "mycli"}
            or words[1].casefold() not in {"goto", "teleport", "传送"}):
        return None
    target = words[2]
    if target.startswith("-") or target.casefold() == "result":
        return None
    return TARGET_ALIASES.get(target, target)


def server_request_id(body_id: str, action: BodyAction) -> str:
    return str(uuid5(NAMESPACE_URL, f"qiandengji/numen/travel/{body_id}/{action.request_id}"))


def tracked_command(body_id: str, action: BodyAction) -> BodyAction:
    target = travel_target(action)
    if target is None:
        raise ValueError("not_a_tracked_travel_action")
    line = f"/mycli goto {target} --request-id {server_request_id(body_id, action)} --json"
    return action.model_copy(update={"args": {"line": line}})


def project_travel(body_id: str, action: BodyAction, native: ActionReceipt) -> ActionReceipt:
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
        text += f' Check this travel with numen_result {{"requestId":"{action.request_id}"}}.'
        data.update(next_safe_read="numen_result", next_safe_args={"requestId": action.request_id})
    return ActionReceipt(request_id=action.request_id, verb="command", status=status, terminal=terminal, text=text, data=data)


def skipped_travel(action, original_id, previous, retry_after_ms, *, team=False):
    target = travel_target(action)
    settled = previous is not None and previous.terminal and previous.status in {"completed", "rejected"}
    if team and retry_after_ms is not None:
        reason = "cooldown"
        text = ("Team travel shares one cooldown across destinations. This request was not sent. "
                "Continue locally or inspect your position. Do not retry before retry_after_ms.")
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
    if settled and retry_after_ms is None and not team:
        data["nextCommand"] = f"/mycli goto {target}"
        text += f" If still away, use a new request for {data['nextCommand']}."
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

