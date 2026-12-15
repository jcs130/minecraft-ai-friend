"""Negotiate the owner connection once. Native v1 RPC keeps its original identifiers."""
from __future__ import annotations

from typing import Any

COMPANION_TOOLS = ("mc_companions", "mymc_companions")
LEGACY_TOOL = "mc_maids"


def companion_id(row: dict[str, Any], fallback: str | None = None) -> str | None:
    """Only accept an explicit ID when all supplied aliases agree."""
    supplied = [row[k] for k in ("companionId", "maidId") if k in row]
    if not supplied:
        return fallback
    if not all(isinstance(v, str) and v for v in supplied) or len({v.lower() for v in supplied}) != 1:
        raise ValueError("companion_identity_conflict")
    return str(supplied[0]).lower()


def companion_rows(data: dict[str, Any], *, legacy_id: bool = False) -> list[dict[str, Any]]:
    """A dual-published roster is one roster, never the union of two lists."""
    def normalized(rows: Any) -> list[dict[str, Any]]:
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError("invalid_companion_roster")
        return [{**{k: v for k, v in row.items() if k != "maidId"},
                 "companionId": companion_id(row, row.get("id") if legacy_id else None)} for row in rows]

    if "companions" not in data:
        return normalized(data.get("maids", data.get("guides")))
    rows = normalized(data["companions"])
    if "maids" in data and rows != normalized(data["maids"]):
        raise ValueError("conflicting_companion_rosters")
    return rows


def tool_arguments(args: dict[str, Any], canonical: bool) -> dict[str, Any]:
    """The body uses Bukkit slots. The modern owner tool accepts window slots."""
    result = dict(args)
    if "maidId" in args or "companionId" in args:
        result.pop("maidId", None)
        result.pop("companionId", None)
        result["companionId" if canonical else "maidId"] = companion_id(args)
    if "playerSlot" in args or "playerWindowSlot" in args:
        if args["action"] != "transfer" or ("playerSlot" in args and "playerWindowSlot" in args):
            raise ValueError("provide a single observed slot for transfer only")
        if "playerWindowSlot" in args:
            slot = result.pop("playerWindowSlot")
            if type(slot) is not int or not 9 <= slot <= 44:
                raise ValueError("playerWindowSlot must be 9–44")
            slot = slot - 36 if slot >= 36 else slot
        else:
            slot = result.pop("playerSlot")
            if type(slot) is not int or not 0 <= slot <= 35:
                raise ValueError("playerSlot must be 0–35")
        if canonical:
            result["playerWindowSlot"] = slot + 36 if slot < 9 else slot
        else:
            result["playerSlot"] = slot
    return result


def owner_reply(result: dict[str, Any], args: dict[str, Any], body: str | None, owner: str) -> dict[str, Any] | None:
    """Use the structured receipt, never infer completion from an appended status line."""
    structured = result.get("structuredContent")
    if not isinstance(structured, dict) or structured.get("protocol") != "agent-mc/v1":
        return None
    payload = structured.get("data")
    if not isinstance(payload, dict):
        return None
    op = payload.get("companionOperation")
    if op is None:
        if structured.get("failed") or result.get("isError"):
            return {"ok": False, "status": "unknown", "reason": "unconfirmed_companion_response"}
        return payload if isinstance(payload.get("ok"), bool) else None
    unknown = {"ok": False, "status": "unknown", "reason": "query_original_companion_request"}
    if not isinstance(op, dict) or not args.get("requestId"):
        return unknown
    try:
        if (not body or companion_id(op) != body or op.get("operationId") != args["requestId"]
                or op.get("action") != args["action"] or op.get("ownerId", owner) != owner):
            return unknown
    except ValueError:
        return unknown
    status = op.get("status")
    if status == "not_dispatched":
        return {"ok": False, "status": status, "reason": op.get("reason") or status}
    if status != "queued" or result.get("isError") or structured.get("failed"):
        return unknown
    return {"ok": True, "status": "queued", "operationId": args["requestId"], "data": op}
