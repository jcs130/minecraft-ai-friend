"""Recognize a returned or ended dungeon session without claiming a teleport.

A rejoin first prints 'loading'. AgentFriend checks the SAME Run again on
the main thread before moving the actor. After that run has ended the callback
cannot move anyone. Enrolling in combat also consumes the return permit.
A current live party membership does not prove that a particular trip worked.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import re
import time
from uuid import uuid4

from agent_mc_harness.models import ActionReceipt, BodyAction
from fenced_walk import lease, native_idle
from gameplay import _stdout, gameplay_receipt, command_transcript as _command
from goal_attempts import slot_goal

REJOIN = re.compile(r"/?mycli dungeon rejoin ([a-z0-9_]{1,48}) "
                    r"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) --json")
# Relative delays, checked only on existing recovery turns. Never infer
# expiry from these intervals or ask the player to issue a second rejoin.
DELAYS = (0, 1, 3, 8, 24, 60, 90, 120, 30, 120, 300, 600, 600)


def _row(text, tag):
    matches = [line for line in _stdout(text) if line.startswith(tag + " ")]
    if len(matches) != 1:
        return None

    def unique(pairs):
        if len(dict(pairs)) != len(pairs):
            raise ValueError("duplicate_key")
        return dict(pairs)

    record = json.loads(matches[0][len(tag)+1:], object_pairs_hook=unique)
    if (isinstance(record, dict) and type(record.get("schemaVersion")) is int
            and record["schemaVersion"] == 1 and record.get("activityType") == "site_dungeon"
            and record.get("commandRoot") == "/mycli dungeon"):
        return record


@dataclass(frozen=True)
class PendingReturn:
    rid: str
    site: str
    run: str
    recipient: str
    query: str
    started: int


def pending_return(port, attempts):
    journal, actor = attempts.journal, attempts.body_id
    if port.action_journal is not journal or port.body != actor or port.ledger.body != actor:
        return None
    head = journal.db.execute("SELECT id FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 1",
                              (actor,)).fetchone()
    if not head:
        return None
    rid = head[0]
    old = journal.receipt(actor, rid)
    if (not old or old.request_id != rid or old.verb != "command" or old.terminal
            or old.status != "accepted" or old.execution_id or old.retry_allowed):
        return None
    action = journal.action(actor, rid)
    if (not action or action.request_id != rid or action.name is not None or action.verb != "command"
            or set(action.args) != {"line"} or not (match := REJOIN.fullmatch(action.args["line"]))):
        return None
    site, run = match.groups()
    slot = attempts.original(slot_goal(action)[0])
    if not slot or slot[0] != rid or slot[1] <= 0:
        return None
    query = f"/mycli dungeon status {site} --json"
    native = _command(port, action)
    if not native:
        return None
    issued = ActionReceipt(request_id=rid, verb="command", status="completed",
                           terminal=True, text=native[:4000])
    info = _row(native, "MC_SITE_DUNGEON_RESULT")
    if (gameplay_receipt(action, issued, actor) != old or not info
            or info.get("id") != site or info.get("run") != run or info.get("runId") != run
            or info.get("recipient") != port.cfg["name"] or info.get("status") != "pending"
            or info.get("reason") != "loading" or info.get("action") != "rejoin"
            or info.get("changed") is not False or info.get("success") is not False
            or info.get("nextCommand") != query):
        return None
    return PendingReturn(rid, site, run, info["recipient"], query, int(slot[1] * 1000))


def session_proof(ticket, text):
    state = _row(text, "MC_SITE_DUNGEON_STATE")
    if not state or state.get("recipient") != ticket.recipient or state.get("id") != ticket.site:
        return None
    if (state.get("run") == state.get("participantRun") == ticket.run
            and state.get("runId", ticket.run) == ticket.run and state.get("active") is True
            and state.get("participant") is True and state.get("lifecycle") == "active"
            and state.get("phase") == "fighting" and state.get("paused") is False
            and state.get("insideCombatArea") is True and state.get("downed") is False
            and state.get("retrying") is False and state.get("fault") == ""
            and state.get("storageRecovery") == "none" and not state.get("endedAt")
            and not state.get("lastOutcome") and not state.get("endReason")):
        # SiteDungeonManager.enroll removes the permit in the same tick.
        # This proves personal participation, not arrival by this command.
        return {"requestId": ticket.rid, "runId": ticket.run, "site": ticket.site,
                "state": "participation_observed", "effects": "unknown"}
    if (state.get("participant") is not False or state.get("active") is not False
            or state.get("phase") != "ended" or state.get("lifecycle") != "ended"
            or state.get("participantRun") != "" or state.get("rescueActive") is not False
            or state.get("outcomeKnown") is not True or state.get("run") or state.get("runId")):
        return None
    last = state.get("lastOutcome")
    if (not isinstance(last, dict) or last.get("id") != ticket.site or last.get("run") != ticket.run
            or last.get("runId", ticket.run) != ticket.run or last.get("lifecycle") != "ended"
            or last.get("active") is not False or last.get("participant") is not False
            or last.get("rescueActive") is not False or not last.get("reason")
            or last["reason"] != state.get("endReason") or type(last.get("endedAt")) is not int
            or type(state.get("endedAt")) is not int or last["endedAt"] != state["endedAt"]
            or not ticket.started <= last["endedAt"] <= time.time_ns() // 1_000_000):
        return None
    return {"requestId": ticket.rid, "runId": ticket.run, "site": ticket.site,
            "endedAt": last["endedAt"], "state": "run_ended", "effects": "unknown"}


class ReturnCheck:
    """Memory-only evidence, revalidated on a new lease. No new scheduler."""
    def __init__(self, body, attempts):
        self.body, self.attempts = body, attempts
        self.key = self.proof = None
        self.due = self.count = 0

    def current(self):
        port = self.body.port
        if (fence := lease(port)) and (ticket := pending_return(port, self.attempts)):
            return port, fence, ticket

    def waiting(self):
        try:
            return pending_return(self.body.port, self.attempts)
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
            return None

    def released(self):
        if self.proof and self.waiting() and self.key == self.current():
            return self.proof

    async def check(self, available, in_flight):
        if not available() or not (key := self.current()):
            return
        port, fence, ticket = key
        if self.key != key:
            self.key, self.proof, self.due, self.count = key, None, 0, 0
        if self.proof or time.monotonic() < self.due or self.count >= len(DELAYS):
            return
        if (not await native_idle(port, fence) or not available() or key != self.current()
                or self.key != key or self.proof or time.monotonic() < self.due or self.count >= len(DELAYS)):
            return
        self.count += 1
        self.due = time.monotonic() + DELAYS[min(self.count, len(DELAYS)-1)]
        query = BodyAction(verb="command", request_id="qr_" + uuid4().hex, args={"line": ticket.query})
        with in_flight():
            async with asyncio.timeout(5):
                result = await self.body.act(query)
        if (not available() or self.key != key or self.current() != key
                or result.request_id != query.request_id or result.verb != "command"
                or not result.terminal or result.status != "completed" or result.execution_id is not None):
            return
        full = _command(port, query, current=True)
        if full and full[:4000] == result.text and (proof := session_proof(ticket, full)):
            self.proof = {**proof, "statusRequestId": query.request_id, "observedAt": time.time_ns() // 1_000_000}
