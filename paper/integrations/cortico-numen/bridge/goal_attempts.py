"""Remember original IDs for repeat-prone goals on a single owned body."""
from __future__ import annotations

import hashlib
import json
import math
import re
import time

from agent_mc_harness.models import BodyAction
from team_travel import TEAM_GOAL, team_delay, team_travel

PROSPECT = re.compile(r"/mycli cast prospect(?: (all|coal|iron|copper|gold|gems|diamond|redstone|ancient))?(?: --json)?")
SHOP_BROKE_GOAL = "command:trade_shop_buy_insufficient_balance"
GUILD_SLOT = "command:guild:contract_slot"
RECYCLE_SLOT = "command:recycle_quote:"
RECYCLE_SALE = "command:recycle_sell:"
QUOTE_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def recycle_args(line):
    """The arena and trade aliases route to the same private ArenaEconomy."""
    if not isinstance(line, str):
        return None
    words = line.split()
    if (len(words) < 3 or words[0].lower() not in {"/mycli", "mycli"}
            or words[1].lower() not in {"arena", "trade"} or words[2].lower() != "recycle"
            or {"--dry-run", "--help"}.intersection(words)):
        return None
    args = [v for v in words[3:] if v not in {"--json", "--text"}] or ["list"]
    args[0] = args[0].lower()
    if args[0] == "quote" and len(args) >= 2:
        args[1] = args[1].lower()
    return args if args[0] in {"quote", "sell", "list"} else None


def recycle_slot(source, slot):
    if not isinstance(slot, (str, int)) or not re.fullmatch(r"[+-]?[0-9]+", str(slot)):
        return None
    number = int(slot)
    if (source == "bag" and 0 <= number <= 35) or (source == "chest" and 1 <= number <= 540):
        return f"{source}:{number}"
    return None


class GoalAttempts:
    def __init__(self, journal, body_id, clock=time.time):
        self.journal = journal
        self.body_id = body_id
        self.clock = clock
        with journal.db:
            journal.db.execute(
                "CREATE TABLE IF NOT EXISTS cortico_goal_attempts ("
                "body TEXT NOT NULL, goal TEXT NOT NULL, request TEXT NOT NULL, started REAL NOT NULL, "
                "PRIMARY KEY(body, goal))"
            )

    def pending_trades(self):
        # Both preview and buy can change hands before opening a native menu.
        # Include pre-upgrade attempts, never guess the outcome from a timeout.
        return [row[0] for row in self.journal.db.execute(
            "SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.verb')='native' "
            "AND json_extract(action,'$.name')='trade' "
            "AND (json_extract(receipt,'$.terminal') IS NOT 1 OR json_extract(receipt,'$.status')='unknown') "
            "ORDER BY rowid DESC LIMIT 2", (self.body_id,))]

    def original(self, goal):
        return self.journal.db.execute(
            "SELECT request, started FROM cortico_goal_attempts WHERE body=? AND goal=?",
            (self.body_id, goal),
        ).fetchone()

    def remember(self, goal, request_id):
        with self.journal.db:
            self.journal.db.execute(
                "INSERT INTO cortico_goal_attempts VALUES (?,?,?,?) "
                "ON CONFLICT(body, goal) DO UPDATE SET request=excluded.request, started=excluded.started",
                (self.body_id, goal, request_id, self.clock()),
            )

    def record_skip(self, action, receipt):
        # Store the refusal in one write. There is no pending native action to recover for this ID.
        with self.journal.db:
            self.journal.db.execute(
                "INSERT INTO dispatch(id,body,action,receipt) VALUES (?,?,?,?)",
                (action.request_id, self.body_id, action.model_dump_json(), receipt.model_dump_json()),
            )

    def _prior_slot(self, goal):
        # Last pre-upgrade attempt, including a different spelling of the
        # command or a native adventure action. Do not adopt an unrelated
        # body's operation or infer a cooldown from an undated old receipt.
        recycle = goal.startswith((RECYCLE_SLOT, RECYCLE_SALE))
        rows = self.journal.db.execute(
            "SELECT id, action FROM dispatch WHERE body=? AND "
            "(?=0 OR json_extract(action,'$.args.line') LIKE '%recycle%') AND "
            "json_extract(receipt,'$.data.dispatchSkipped') IS NOT 1 AND "
            "(json_extract(action,'$.verb')='command' OR json_extract(action,'$.name')='adventure_action') "
            "ORDER BY rowid DESC", (self.body_id, recycle))
        for rid, raw in rows:
            action = BodyAction.model_validate_json(raw)
            if action.request_id != rid:
                continue
            if (key := slot_goal(action)) and key[0] == goal:
                return rid, None
        return None

    def duplicate(self, goal, cooldown, *, legacy_command=None, rejected_only=False, reasons=None):
        original = self.original(goal)
        if original is None and (goal in {TEAM_GOAL, GUILD_SLOT} or goal.startswith((RECYCLE_SLOT, RECYCLE_SALE))):
            original = self._prior_slot(goal)
        elif original is None and legacy_command is not None:
            old = self.journal.db.execute(
                "SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.verb')='command' "
                "AND json_extract(action,'$.args.line')=? "
                "AND json_extract(receipt,'$.data.kind') IS NOT 'tracked_travel_gate' ORDER BY rowid DESC LIMIT 1",
                (self.body_id, legacy_command),
            ).fetchone()
            if old is not None:
                original = (old[0], None)
        if original is None:
            return None
        request_id, started = original
        receipt = self.journal.receipt(self.body_id, request_id)
        if receipt is None or not receipt.terminal or receipt.status == "unknown":
            return None if rejected_only else (request_id, receipt, "same_goal_has_unconfirmed_outcome", None)
        reason = receipt.data.get("reason") if isinstance(receipt.data, dict) else None
        if rejected_only and receipt.status != "rejected" and (not reasons or reason not in reasons):
            return None
        if goal == TEAM_GOAL:
            cooldown = team_delay(receipt)
        if (goal.startswith("command:journal submit ") and receipt.status == "rejected"
                and (receipt.data or {}).get("kind") == "journal_refusal"
                and reason == "task_not_submittable"):
            # Only this original run and stage. Unknown effects above retain
            # their indefinite original-ID guard. An elapsed delay never submits.
            cooldown = 60
        if goal == "command:cast prospect" and (receipt.data or {}).get("kind") == "prospect_scan":
            seconds = receipt.data.get("waitSeconds")
            if type(seconds) is int and 1 <= seconds <= 30:
                cooldown = seconds
        if goal.startswith("command:cast ") and receipt.status == "rejected" and reason == "cooldown":
            record = receipt.data.get("receipt") or {}
            if (record.get("type") == "cast_refusal" and record.get("changed") is False
                    and goal == "command:cast " + str(record.get("skillId"))
                    and type(record.get("waitSeconds")) is int and 1 <= record["waitSeconds"] <= 9999):
                cooldown = record["waitSeconds"]
        if goal.startswith(RECYCLE_SALE):
            # Quotes are single use. Never replace an uncertain sale with a fresh write.
            return request_id, receipt, "recycle_sale_already_attempted", None
        if goal.startswith(RECYCLE_SLOT):
            if receipt.status != "rejected" or reason != "not_recyclable_or_protected":
                return None
            # A newer server eligibility list is positive evidence of a changed slot.
            # An empty page, another body or a new quantity is not.
            if self.journal.db.execute(
                "SELECT 1 FROM dispatch d, json_each(d.receipt,'$.data.receipt.eligibleSlots') s "
                "WHERE d.body=? AND d.rowid>(SELECT rowid FROM dispatch WHERE body=? AND id=?) "
                "AND json_extract(d.receipt,'$.request_id')=d.id AND json_extract(d.receipt,'$.status')='completed' "
                "AND json_extract(d.receipt,'$.data.reason')='recycle_listed' AND s.value=? LIMIT 1",
                (self.body_id, self.body_id, request_id, goal.removeprefix(RECYCLE_SLOT)),
            ).fetchone():
                return None
        if cooldown and started is not None:
            retry_after_ms = math.ceil((started + cooldown - self.clock()) * 1000)
            if retry_after_ms > 0:
                return request_id, receipt, "same_goal_recently_attempted", retry_after_ms
        return None


def slot_goal(action):
    if team_travel(action):
        return TEAM_GOAL, 0
    if action.verb == "native" and action.name == "adventure_action" and action.args.get("kind") == "accept_quest":
        return GUILD_SLOT, 0
    return command_goal(action.args.get("line", "")) if action.verb == "command" else None


def command_goal(line):
    recycle = recycle_args(line)
    if recycle:
        if recycle[0] == "quote" and len(recycle) in {3, 4} and (slot := recycle_slot(*recycle[1:3])):
            return RECYCLE_SLOT + slot, 120
        if recycle[0] == "sell" and len(recycle) == 2 and QUOTE_ID.fullmatch(recycle[1]):
            return RECYCLE_SALE + recycle[1], 0
        return None
    words = line.split()
    if not words or words[0].lower() not in {"/mycli", "mycli"}:
        return None
    words = words[1:]
    if {"--help", "--dry-run"}.intersection(words):
        return None
    if words and words[-1] == "--json":
        words = words[:-1]
    if (len(words) >= 2 and words[0].lower() in {"guild", "公会", "工会"}
            and words[1].lower() in {"accept", "abandon", "接单", "放弃"}):
        # One private active slot. Never mutate it again until the first
        # command has a known outcome, even if the new call changes the ID.
        return GUILD_SLOT, 0
    if words[:3] == ["guild", "exam", "start"] and len(words) >= 4:
        return "command:" + " ".join(words), 120
    if len(words) >= 4 and [s.casefold() for s in words[:2]] == ["dungeon", "rejoin"]:
        # The original run ID, not flag placement or aliases, owns this effect.
        parts = [word.casefold() for word in words if word.casefold() != "--json"]
        if len(parts) == 4:
            return "command:" + " ".join(parts), 0
    if len(words) >= 3 and tuple(words[:2]) in {("dungeon", "start"), ("dungeon", "choose"), ("dungeon", "rejoin"), ("journal", "submit")}:
        return "command:" + " ".join(words), 0
    if len(words) >= 4 and words[:3] == ["trade", "shop", "buy"]:
        return "command:trade_shop_buy:" + " ".join(word.casefold() for word in words[3:]), 120
    if len(words) >= 3 and words[0] == "trade" and words[1] in {"buy", "sell", "find"}:
        return "command:trade_board:" + " ".join(word.casefold() for word in words[1:]), 60
    # Asynchronous travel completion is delivered separately by the server.
    # Its command only advises checking live state while that event is unlinked.
    if PROSPECT.fullmatch(line):
        return "command:cast prospect", 0
    if len(words) >= 2 and words[0] == "cast":
        return "command:" + " ".join(words), 0
    return None


def sequence_goal(steps):
    if all(step["skill"] in {"find", "probe"} for step in steps):
        return None
    payload = json.dumps(steps, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return "sequence:" + hashlib.sha256(payload.encode()).hexdigest()
