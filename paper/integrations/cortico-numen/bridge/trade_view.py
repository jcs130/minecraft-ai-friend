"""Typed native merchant preview and bounded trading via the existing Numen driver."""
from __future__ import annotations

import re
from dataclasses import replace

from extended_skills import REGISTRY_ID, trade_preview
from gameplay import _stdout

TRADE = "trade"
TARGET_RE = re.compile(r"[^\x00-\x1f\x7f]{1,64}")
TRADE_SCHEMA = {
    "type": "object",
    "properties": {
        "operation": {"type": "string", "enum": ["preview", "buy"]},
        "target": {"type": "string", "minLength": 1, "maxLength": 64},
        "offer": {"type": "integer", "minimum": 1, "maximum": 32},
        "count": {"type": "integer", "minimum": 1, "maximum": 4},
    },
    "required": ["operation"],
    "additionalProperties": False,
}
DONE_RE = re.compile(
    r"QD_TRADE_DONE ((?:villager|wandering_trader)@[0-9a-f]+) (\d+) (\d+) ([a-z0-9_.:/-]+) (\d+)"
)
LOCAL_REFUSALS = {
    "Hosted control unavailable; this new action was not dispatched.",
    "Hosted transport is recovering; this action was not dispatched.",
    "request_id_conflict; query the original request",
}


def validate_trade(args):
    if not isinstance(args, dict):
        raise ValueError("trade_arguments_must_be_an_object")
    op = args.get("operation")
    if op not in {"preview", "buy"}:
        raise ValueError("trade_requires_operation_preview_or_buy")
    if "target" in args:
        target = args["target"]
        if not isinstance(target, str) or not TARGET_RE.fullmatch(target) or not target.strip():
            raise ValueError("trade_target_must_be_printable_1_to_64_chars")
    if op == "preview":
        if set(args) - {"operation", "target"}:
            raise ValueError("trade_preview_accepts_only_operation_and_optional_target")
        return
    if set(args) - {"operation", "target", "offer", "count"}:
        raise ValueError("trade_buy_accepts_only_operation_target_offer_count")
    offer = args.get("offer")
    count = args.get("count", 1)
    if type(offer) is not int or not 1 <= offer <= 32:
        raise ValueError("trade_buy_requires_offer_1_to_32")
    if type(count) is not int or not 1 <= count <= 4:
        raise ValueError("trade_buy_count_must_be_1_to_4")


def measured_trade(raw, operation, request_id):
    native = raw.data if isinstance(raw.data, dict) else {}
    if raw.status in {"rejected", "failed", "unsupported", "blocked_by_safety"} and (
        native.get("dispatched") is False or raw.text in LOCAL_REFUSALS
    ):
        return replace(
            raw,
            status="rejected",
            text="Trade action was declined before dispatch. Retry when the body is ready.",
            data={"kind": "trade", "operation": operation, "reason": "not_dispatched", "effectsPossible": False},
        )
    if raw.status != "completed":
        if raw.status in ("failed", "rejected", "cancelled"):
            return replace(raw, data={**(raw.data or {}), "kind": "trade", "operation": operation, "effectsPossible": True})
        return raw

    lines = _stdout(raw.text)
    markers = [
        tuple(line.partition(" ")[::2])
        for line in lines
        if line.startswith(("QD_TOOLKIT_OK ", "QD_TOOLKIT_BLOCKED ", "QD_TOOLKIT_PARTIAL "))
    ]
    if len(markers) != 1:
        return replace(
            raw,
            status="unknown",
            text=f'Trade outcome unconfirmed. Check numen_result {{"requestId":"{request_id}"}}.',
            data={"kind": "trade", "operation": operation, "next_safe_read": "numen_result",
                  "next_safe_args": {"requestId": request_id}},
        )
    marker, message = markers[0]
    state = {"QD_TOOLKIT_OK": "completed", "QD_TOOLKIT_BLOCKED": "rejected", "QD_TOOLKIT_PARTIAL": "failed"}[marker]
    evidence = {
        "kind": "trade",
        "operation": operation,
        "toolkitOutcome": state,
        "effectsPossible": marker == "QD_TOOLKIT_PARTIAL",
    }
    if marker == "QD_TOOLKIT_BLOCKED" and message == "The selected trader did not open a trade menu.":
        # The Lua preamble can move held items before use.entity fails.
        evidence.update(effectsPossible=True, menuOpened=False, reason="merchant_menu_unavailable")
        message = "该对象未打开交易界面。先核对手持和背包，改找其他商人或换目标。"
    if marker == "QD_TOOLKIT_OK" and operation == "preview":
        offers = trade_preview(lines)
        if offers is None:
            return replace(
                raw,
                status="unknown",
                text="The merchant offer list could not be verified. Check the original receipt.",
                data=evidence,
            )
        evidence.update(offers)
    elif marker == "QD_TOOLKIT_OK" and operation == "buy":
        done_rows = [m.groups() for line in lines if (m := DONE_RE.fullmatch(line))]
        if len(done_rows) != 1:
            return replace(
                raw,
                status="unknown",
                text="Trade completion could not be verified. Check inventory and original receipt.",
                data={**evidence, "effectsPossible": True},
            )
        entity_id, offer_str, trades_str, item_id, gained_str = done_rows[0]
        if ":" not in item_id or not REGISTRY_ID.fullmatch(item_id):
            return replace(
                raw,
                status="unknown",
                text="Trade output item could not be verified. Check inventory and original receipt.",
                data={**evidence, "effectsPossible": True},
            )
        evidence.update({
            "entityId": entity_id,
            "offer": int(offer_str),
            "tradesCompleted": int(trades_str),
            "output": {"itemId": item_id, "gained": int(gained_str)},
            "effectsApplied": True,
        })
    return replace(raw, status=state, text=message, data=evidence)
