"""Typed view and guarded close of the current native container."""
from __future__ import annotations

import re
from dataclasses import replace

from gameplay import _stdout


CONTAINER = "container"
MENU = r"[A-Za-z][A-Za-z0-9_$]{0,79}"
CONTAINER_SCHEMA = {"type": "object", "properties": {"operation": {"enum": ["status", "close"]},
                    "expectedMenu": {"type": "string", "pattern": f"^{MENU}$"}},
                    "required": ["operation"], "additionalProperties": False}
MARKER = re.compile(rf"QD_CONTAINER (status|close) (observed|closed|unchanged|refused|unconfirmed) ({MENU}) ([01]) ([01]) ([01]) ([01]) ([a-z_]+)")
STATUS = 'numen_container {"operation":"status"}'
CLOSE = 'numen_container {"operation":"close","expectedMenu":"<menu returned by status>"}'
HINTS = {
    "menu_unavailable": f"Window details are unavailable. Read {STATUS} again.",
    "unsupported_menu": "This menu is outside the safe close tool's supported layouts. Leave it intact.",
    "safe_close_unavailable": "This server has no guarded close operation. Leave the menu and its items intact.",
    "cursor_occupied": "The cursor holds an item. Put it away normally before closing. No item was moved.",
    "temporary_slots_occupied": "Retrieve items from the crafting or trade slots before closing. No item was moved.",
    "already_closed": "The body's inventory is already the active menu.",
    "ready_to_close": f"The current menu is safe to close with {CLOSE}.",
    "menu_changed": f"The current menu differs from expectedMenu. Read {STATUS} again.",
    "closed": "The native menu closed and the body's inventory is now active.",
}
REFUSALS = {"menu_changed", "menu_unavailable", "unsupported_menu", "safe_close_unavailable", "cursor_occupied", "temporary_slots_occupied"}
LOCAL_REFUSALS = {
    "Hosted control unavailable; this new action was not dispatched.",
    "Hosted transport is recovering; this action was not dispatched.",
    "request_id_conflict; query the original request",
}


def validate_container(args):
    if args == {"operation": "status"}:
        return
    menu = args.get("expectedMenu")
    if (set(args) == {"operation", "expectedMenu"} and args.get("operation") == "close"
            and isinstance(menu, str) and re.fullmatch(MENU, menu)):
        return
    raise ValueError(f"invalid_container_request: use {STATUS} or {CLOSE}.")


def measured_container(raw, operation, request_id):
    matches = [part.groups() for line in _stdout(raw.text) if (part := MARKER.fullmatch(line))]
    next_read = {"kind": "container", "operation": operation, "next_safe_read": "numen_result",
                 "next_safe_args": {"requestId": request_id}}
    if raw.status == "completed" and len(matches) == 1:
        verb, outcome, menu, opened, cursor, temporary, safe, reason = matches[0]
        normal_inventory = (menu, opened, cursor, temporary, safe) == ("InventoryMenu", "0", "0", "0", "0")
        observed = operation == "status" and outcome == "observed" and reason in HINTS
        refused = operation == "close" and outcome == "refused" and reason in REFUSALS
        closed = operation == "close" and normal_inventory and (outcome, reason) in {
            ("closed", "closed"), ("unchanged", "already_closed"),
        }
        valid = operation == verb and (observed or refused or closed)
        if valid:
            data = {"kind": "container", "operation": operation, "menu": menu, "open": opened == "1",
                    "cursorOccupied": cursor == "1", "temporarySlotsOccupied": temporary == "1", "canClose": safe == "1",
                    "reason": reason, "changed": outcome == "closed"}
            return replace(raw, status="rejected" if refused else "completed", text=HINTS[reason], data=data)
    native = raw.data if isinstance(raw.data, dict) else {}
    if raw.status in {"rejected", "failed", "unsupported", "blocked_by_safety"} and (
            native.get("dispatched") is False or raw.text in LOCAL_REFUSALS):
        return replace(raw, status="rejected", text=f"Container action was declined before dispatch. Read {STATUS} when the body is ready.",
                       data={"kind": "container", "operation": operation, "reason": "not_dispatched", "changed": False})
    if operation == "status" and raw.status != "accepted":
        return replace(raw, status="failed", text=f"Window status could not be verified. Read {STATUS} again.",
                       data={"kind": "container", "operation": operation, "reason": "view_unavailable", "changed": False})
    return replace(raw, status="accepted" if raw.status == "accepted" else "unknown", data=next_read,
                   text=f'Window result unconfirmed. Check numen_result {{"requestId":"{request_id}"}}.')
