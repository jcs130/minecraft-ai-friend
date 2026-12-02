"""Project the real own-Minepacks receipt from the fenced player's command."""
from __future__ import annotations

import re
from uuid import uuid4

from agent_mc_harness.models import ActionReceipt, BodyAction
from gameplay import _records, _stdout


_ITEM = re.compile(r"minecraft:[a-z0-9_]{1,80}")
_REQUEST = re.compile(r"[A-Za-z0-9_-]{8,48}")


def make_backpack(args: dict, request_id: str) -> BodyAction:
    operation = args.get("operation")
    item = args.get("itemId")
    if operation == "status" and set(args) == {"operation"}:
        line = "/mycli inventory backpack status"
    elif (operation in {"deposit", "retrieve"} and set(args) == {"operation", "itemId"}
          and isinstance(item, str) and _ITEM.fullmatch(item) and _REQUEST.fullmatch(request_id)):
        line = f"/mycli inventory backpack {operation} {request_id} {item}"
    else:
        raise ValueError("invalid_backpack_request")
    return BodyAction(verb="command", request_id=request_id, args={"line": line})


def backpack_intent(action: BodyAction) -> tuple[str, str, str] | None:
    if action.verb != "command":
        return None
    words = action.args.get("line", "").split()
    if words[-1:] == ["--json"]:
        words.pop()
    if words[:3] != ["/mycli", "inventory", "backpack"]:
        return None
    if words[3:] == ["status"]:
        return "status", "", ""
    if (len(words) == 6 and words[3] in {"deposit", "retrieve"}
            and _REQUEST.fullmatch(words[4]) and _ITEM.fullmatch(words[5])):
        return words[3], words[4], words[5]
    return None


def project_backpack(body_id: str, action: BodyAction, native: ActionReceipt) -> ActionReceipt:
    intent = backpack_intent(action)
    if intent is None:
        return native
    operation, request_id, item = intent
    rows = [row for row in _records(_stdout(native.text), "MC_BACKPACK")
            if row.get("scope") == "minepacks_self"
            and str(row.get("playerUuid")) == body_id
            and row.get("requestId") == request_id
            and ((row.get("operation"), row.get("itemId")) == (operation, item)
                 or row.get("operation") == "result" and row.get("status") == "unknown")]
    receipt = rows[-1] if rows else {}
    status = receipt.get("status", "unknown")
    if status not in {"accepted", "rejected", "completed", "unknown"}:
        status = "unknown"
    if status == "completed" and operation != "status" and receipt.get("moved") != 1:
        status = "unknown"
    terminal = status in {"completed", "rejected"}
    reason = receipt.get("reason", "backpack_receipt_unverified")
    return ActionReceipt(request_id=action.request_id, verb="command", status=status, terminal=terminal,
                         text=f"Minepacks {operation}: {reason}.",
                         data={"kind": "minepacks_backpack", "reason": reason, "receipt": receipt,
                               **({"next_safe_read": "numen_result"} if not terminal else {})})


async def read_backpack(body, body_id: str, action: BodyAction) -> ActionReceipt:
    intent = backpack_intent(action)
    if intent is None or intent[0] == "status":
        return project_backpack(body_id, action, await body.result(action.request_id))
    readonly = BodyAction(verb="command", request_id="qb_" + uuid4().hex,
                          args={"line": f"/mycli inventory backpack result {intent[1]}"})
    return project_backpack(body_id, action, await body.act(readonly))
