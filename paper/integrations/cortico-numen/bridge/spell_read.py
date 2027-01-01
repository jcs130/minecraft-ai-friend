"""Narrow, local-only correction of a prior cast's explicit refusal.

The command fingerprint is recomputed from the original arguments. Neither
a newer session nor elapsed time establishes a spell outcome. Never issue Lua.
"""
from __future__ import annotations

import json
import sqlite3

from agent_mc_harness.models import ActionReceipt
from fenced_walk import lease
from gameplay import CAST_LINE, gameplay_receipt, command_transcript
from goal_attempts import slot_goal


def refused_cast(port, attempts, goal, rid):
    journal, actor = attempts.journal, attempts.body_id
    if (port.body != actor or port.cfg["bodyId"] != actor or port.ledger.body != actor
            or port.action_journal is not journal):
        return None
    previous = journal.receipt(actor, rid)
    if (not previous or previous.terminal or previous.status != "unknown"
            or previous.verb != "command" or previous.request_id != rid or previous.execution_id is not None):
        return None
    command = journal.action(actor, rid)
    if (not command or command.request_id != rid or command.name is not None or command.verb != "command"
            or set(command.args) != {"line"} or not (match := CAST_LINE.fullmatch(command.args["line"]))
            or slot_goal(command) != (goal, 0)):
        return None
    before = previous.data or {}
    if (before.get("kind") != "cast" or before.get("skillId") != match[1]
            or before.get("reason") != "cast_effect_unconfirmed" or before.get("records") != []):
        return None
    text = command_transcript(port, command)
    if not text or len(text) >= 4000 or text.count("stdout:\n") != 1 or "stderr:" in text:
        return None
    saved = port.ledger.get(rid, port.task_connection)
    original = before.get("originalReceipt") or {}
    if original != saved["data"]:
        # Earlier synchronous results exposed the original wire envelope.
        if original.get("id") != rid or original.get("state") not in {"completed", "partial"}:
            return None
        message = original.get("message")
        if message != text:
            wire = json.loads(message)
            if wire.get("success") is not True or wire.get("message") != text:
                return None
    first = ActionReceipt(request_id=rid, verb="command", status="completed", terminal=True, text=text)
    evidence = gameplay_receipt(command, first, actor)
    if (evidence.status != "rejected" or not evidence.terminal
            or evidence.data.get("effectsApplied") is not False
            or evidence.data.get("receipt", {}).get("type") != "cast_refusal"):
        return None
    # Retain the original native evidence in its own ledger. Do not expose
    # internal connection details to the model in this new terminal.
    return evidence.model_copy(update={"data": {**evidence.data,
        "previousReason": before["reason"], "source": "original_native_command"}})


def reconcile_cast_refusals(port, attempts):
    journal, actor = attempts.journal, attempts.body_id
    changed = 0
    try:
        fence = lease(port)
        if not fence:
            return 0
        pending = journal.db.execute(
            "SELECT g.goal,g.request FROM cortico_goal_attempts g JOIN dispatch d "
            "ON g.body=d.body AND g.request=d.id WHERE g.body=? AND g.goal LIKE 'command:cast %' "
            "AND json_extract(d.receipt,'$.data.reason')='cast_effect_unconfirmed'", (actor,)).fetchall()
        for goal, rid in pending:
            try:
                evidence = refused_cast(port, attempts, goal, rid)
                if (evidence and lease(port) == fence and attempts.original(goal)[0] == rid
                        and evidence == refused_cast(port, attempts, goal, rid)):
                    journal.settle(actor, evidence)
                    changed += 1
            except (KeyError, ValueError, TypeError, AttributeError):
                continue  # Retain malformed, foreign or ambiguous effects unchanged.
    except (RuntimeError, sqlite3.Error, OSError, AttributeError):
        return changed
    return changed
