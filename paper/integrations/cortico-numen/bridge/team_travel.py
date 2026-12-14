"""Body-scoped rendezvous. Team travel is synchronous, unlike waypoint travel."""
from __future__ import annotations

import json
import re
from uuid import UUID

from agent_mc_harness.body import adventure
from agent_mc_harness.body.base import rendezvous_arrival
from agent_mc_harness.models import ActionReceipt


TEAM_GOAL = "command:locate:tp"
# AgentFriend.teamTeleportAt is keyed by the actor UUID, never the destination.
TEAM_COOLDOWN = 20
_ARRIVAL = re.compile(r"已安全抵达 (\S+) 身边。 dimension=([a-z0-9_.-]+:[a-z0-9_./-]+) "
                      r"x=(-?\d+) y=(-?\d+) z=(-?\d+)")
_COOLDOWN = re.compile(r"传送冷却还剩 (\d{1,2}) 秒")
_DENIALS = {
    "队友不在线或不可定位；": "unknown_or_hidden",
    "当前世界没有可传送的在线队友；": "unknown_or_hidden",
    "有多位同名伙伴。": "ambiguous_name",
    "用法：/mycli locate list": "invalid_arguments",
}


def locate_target(line):
    """None for unrelated commands. Empty denotes a malformed travel invocation."""
    words = line.split()
    if (len(words) < 3 or words[0].lower() not in {"/mycli", "mycli"}
            or words[1].lower() not in {"locate", "找队友"} or words[2].lower() not in {"tp", "传送"}
            or {"--help", "--dry-run"}.intersection(words)):
        return None
    if words[-1] == "--json":
        words.pop()
    return words[3] if len(words) == 4 and not words[3].startswith("--") else ""


def team_travel(action):
    if action.verb == "command":
        return bool(locate_target(action.args.get("line", "")))
    return action.verb == "native" and action.name == adventure.ACT and action.args.get("kind") in {
        "meet_character", "meet_partner"}


OFFER_ID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
ENTRY_LINE = re.compile(r"/?mycli dungeon enter ([a-z0-9_]{1,48})(?: --confirm (" + OFFER_ID + r"))?(?: --json)?")


def structured_command(action):
    # Keep the original intent and ID in dispatch. Only request richer output
    # where both grammars have the same semantics (传送 is legacy-only).
    if action.verb == "command" and ENTRY_LINE.fullmatch(line := action.args["line"]):
        # The GUI offer is invisible to a hosted body. Ask for the same
        # server decision in JSON. Never choose, invent or submit a token.
        if not line.endswith(" --json"):
            return action.model_copy(update={"args": {"line": line + " --json"}})
    if action.verb == "command" and locate_target(line := action.args["line"]):
        words = line.split()
        if len(words) == 4 and words[2].lower() == "tp" and len(line) <= 249:
            return action.model_copy(update={"args": {"line": line + " --json"}})
    return action


def _uuid(value):
    try:
        return str(UUID(value)) if isinstance(value, str) else None
    except ValueError:
        return None


def _legacy(lines, target, body_id):
    denied, message = adventure.travel_denial(lines)
    reason = denied.get("reason") or next((reason for text in lines for prefix, reason in _DENIALS.items()
                                           if text.startswith(prefix)), None)
    arrivals = [match.groups() for text in lines if (match := _ARRIVAL.fullmatch(text))]
    result = {"action": "tp", "actorUuid": body_id, "legacy": True}
    if reason and not arrivals:
        if reason in {"unsafe_destination", "team_admission_unconfirmed"}:
            return None
        wait = _COOLDOWN.match(message)
        if wait and 0 < int(wait[1]) <= TEAM_COOLDOWN:
            result["retryAfterSeconds"] = int(wait[1])
        return {**result, "ok": False, "status": "refused", "reason": reason, "arrivalConfirmed": False}
    if not reason and len(arrivals) == 1:
        name, dimension, x, y, z = arrivals[0]
        if name.casefold() == target.casefold() or target.casefold() == "nearest":
            return {**result, "ok": True, "status": "arrived", "reason": "arrived", "arrivalConfirmed": True,
                    "targetName": name, "actualPosition": {"dimension": dimension, "x": int(x), "y": int(y), "z": int(z)}}
    return None


def _structured(rows, target, body_id):
    # MC_LOCATE predates schemaVersion. Never fall back to text on an incomplete,
    # contradictory or foreign structured response.
    if len(rows) != 1 or not body_id:
        return None
    try:
        row = json.loads(rows[0])
    except (ValueError, RecursionError):
        return None
    if (not isinstance(row, dict) or row.get("action") != "tp" or row.get("actorUuid") != body_id
            or type(row.get("schemaVersion", 1)) is not int or row.get("schemaVersion", 1) != 1
            or not isinstance(row.get("reason"), str) or not row["reason"]):
        return None
    if row["reason"] == "invalid_arguments" and not target and row.get("ok") is False:
        return {**row, "status": "refused", "arrivalConfirmed": False}
    requested, actual = _uuid(target), _uuid(row.get("targetUuid"))
    if (requested and requested != actual) or ("targetUuid" in row and not actual):
        return None
    if (target and actual and actual != body_id and row.get("status") == "arrived"
            and row.get("ok") is True and row["reason"] == "arrived"
            and row.get("arrivalConfirmed") is True and rendezvous_arrival(
                row.get("actualPosition"), row.get("targetPosition"))):
        return row
    if (row.get("status") == "refused" and row.get("ok") is False and row.get("arrivalConfirmed") is False
            and row["reason"] not in {"arrived", "unsafe_destination", "team_admission_unconfirmed", "charge_unconfirmed"}):
        return row
    return None


def unconfirmed(request_id, verb):
    return ActionReceipt(request_id=request_id, verb=verb, status="unknown", terminal=False,
                         text="Team travel unconfirmed. Check the original request and current position. Do not resend.",
                         data={"kind": "gameplay_command", "reason": "locate_effect_unconfirmed",
                               "next_safe_read": "numen_result", "next_safe_args": {"requestId": request_id}})


def team_receipt(receipt, line, target, lines, body_id):
    structured = [row[len("MC_LOCATE "):] for row in lines if row.startswith("MC_LOCATE ")]
    head = receipt.text.partition("stdout:\n")[0]
    # A named destination can have a different public alias. The command echo
    # binds the actual argument before considering the server-resolved UUID.
    echo = 'numen_command_receipt = {command = "'
    echoed = any(echo + cmd + '",' in head for cmd in (line.strip(), line.strip() + " --json"))
    row = None
    if (echoed or (echo not in head and _uuid(target))) and body_id:
        if structured:
            row = _structured(structured, target, body_id)
            if row and row["ok"] and adventure.travel_denial(lines)[0]:
                row = None
            if row and not row["ok"] and any(_ARRIVAL.fullmatch(text) for text in lines):
                row = None
        elif not line.rstrip().endswith(" --json") and ' --json",' not in head:
            row = _legacy(lines, target, body_id)
    if not row:
        return unconfirmed(receipt.request_id, receipt.verb)
    data = {"kind": "gameplay_command", "reason": row["reason"], "receipt": {**row, "type": "MC_LOCATE"}}
    if not row["ok"]:
        data["next_safe_command"] = "/mycli locate list --json"
    seconds = retry_seconds(row)
    return receipt.model_copy(update={
        "status": "completed" if row["ok"] else "rejected", "terminal": True, "data": data,
        "text": "\n".join(lines), "retry_after_ms": 1000 * seconds if seconds else None,
    })


def retry_seconds(row):
    if row.get("reason") == "arrived":
        return TEAM_COOLDOWN
    if row.get("reason") == "cooldown":
        wait = row.get("retryAfterSeconds")
        return wait if type(wait) is int and 0 < wait <= TEAM_COOLDOWN else TEAM_COOLDOWN
    return 0


def team_delay(receipt):
    """A successful native adventure and the raw player command share this spell."""
    if receipt.status == "completed":
        return TEAM_COOLDOWN
    if receipt.status != "rejected" or not isinstance(receipt.data, dict):
        return 0
    if receipt.data.get("kind") == "gameplay_command":
        return retry_seconds(receipt.data.get("receipt", {}))
    evidence = receipt.data.get("adventure", {})
    if evidence.get("kind") == "meet_partner" and evidence.get("reason") == "cooldown":
        wait = next((m for msg in evidence.get("messages", []) if (m := _COOLDOWN.match(msg))), None)
        return retry_seconds({"reason": "cooldown", "retryAfterSeconds": int(wait[1]) if wait else None})
    return next((retry_seconds(item["value"]) for item in evidence.get("records", [])
                 if item.get("type") == "MC_LOCATE" and isinstance(item.get("value"), dict)), 0)
