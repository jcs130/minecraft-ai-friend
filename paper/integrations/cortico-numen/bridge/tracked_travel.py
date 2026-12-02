"""Bridge a fenced Cortico action to its own durable server travel receipt."""
from __future__ import annotations

from uuid import NAMESPACE_URL, uuid4, uuid5

from agent_mc_harness.models import ActionReceipt, BodyAction
from gameplay import _records, _stdout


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
    return {"公会": "guild", "工会": "guild", "试炼场": "arena"}.get(target, target)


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
    rows = [
        row for row in _records(_stdout(native.text), "MC_TRAVEL_REQUEST")
        if row.get("requestId") == server_id
        and (isinstance(row.get("target"), str) and row["target"].casefold() == (target or "").casefold()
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
    return ActionReceipt(request_id=action.request_id, verb="command", status=status, terminal=terminal,
                         text=f"Travel {status} for {target}: {reason}.",
                         data={"kind": "tracked_travel", "serverRequestId": server_id, "target": target,
                               "reason": reason, "receipt": result,
                               **({"next_safe_read": "numen_result"} if not terminal else {})})


async def read_travel(body, body_id: str, action: BodyAction) -> ActionReceipt:
    command = BodyAction(verb="command", request_id="qr_" + uuid4().hex,
                         args={"line": f"/mycli goto result {server_request_id(body_id, action)} --json"})
    return project_travel(body_id, action, await body.act(command))

