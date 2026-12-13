"""Remember original IDs for repeat-prone goals on a single owned body."""
from __future__ import annotations

import hashlib
import json
import time


SHOP_BROKE_GOAL = "command:trade_shop_buy_insufficient_balance"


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

    def record_travel_skip(self, action, receipt):
        # Store the refusal in one write. There is no pending native action to recover for this ID.
        with self.journal.db:
            self.journal.db.execute(
                "INSERT INTO dispatch(id,body,action,receipt) VALUES (?,?,?,?)",
                (action.request_id, self.body_id, action.model_dump_json(), receipt.model_dump_json()),
            )

    def duplicate(self, goal, cooldown, *, legacy_command=None, rejected_only=False, reasons=None):
        original = self.original(goal)
        if original is None and legacy_command is not None:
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
        if cooldown and started is not None:
            retry_after_ms = round((started + cooldown - self.clock()) * 1000)
            if retry_after_ms > 0:
                return request_id, receipt, "same_goal_recently_attempted", retry_after_ms
        return None


def command_goal(line):
    words = line.split()
    if not words or words[0].lower() not in {"/mycli", "mycli"}:
        return None
    words = words[1:]
    if {"--help", "--dry-run"}.intersection(words):
        return None
    if words and words[-1] == "--json":
        words = words[:-1]
    if words[:3] == ["guild", "exam", "start"] and len(words) >= 4:
        return "command:" + " ".join(words), 120
    if len(words) >= 3 and tuple(words[:2]) in {("dungeon", "start"), ("dungeon", "choose"), ("dungeon", "rejoin"), ("journal", "submit")}:
        return "command:" + " ".join(words), 0
    if len(words) >= 4 and words[:3] == ["trade", "shop", "buy"]:
        return "command:trade_shop_buy:" + " ".join(word.casefold() for word in words[3:]), 120
    if len(words) >= 3 and words[0] == "trade" and words[1] in {"buy", "sell", "find"}:
        return "command:trade_board:" + " ".join(word.casefold() for word in words[1:]), 60
    # Asynchronous travel completion is delivered separately by the server.
    # Its command only advises checking live state while that event is unlinked.
    if len(words) >= 2 and words[0] == "cast":
        return "command:" + " ".join(words), 0
    return None


def sequence_goal(steps):
    if all(step["skill"] in {"find", "probe"} for step in steps):
        return None
    payload = json.dumps(steps, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return "sequence:" + hashlib.sha256(payload.encode()).hexdigest()
