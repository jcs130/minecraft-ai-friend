"""Gate repeat-prone starts using live, owner-scoped gameplay progress."""
from __future__ import annotations

import json
import math
import re
import time
from uuid import uuid4

from agent_mc_harness.models import BodyAction
from gameplay import _records, _stdout

IDENT = re.compile(r"[a-z0-9_]{1,32}")
TRAVERSAL_PROOFS = frozenset({"door_passage", "ladder_ascent"})
TRAVERSAL_STATUS = "/mycli world practice status"
NATIVE_EVIDENCE = "server_observed_native_action"
DUNGEON_REVIEW_MS = 5 * 60 * 1000


def unavailable_dungeon(row, target):
    """The preflight already contains a private answer. Never start a known closed site."""
    advice = row.get("guidance")
    if (not isinstance(advice, dict) or row.get("activityType") != "site_dungeon"
            or row.get("commandRoot") != "/mycli dungeon" or row.get("id") != target
            or type(row.get("schemaVersion")) is not int or row["schemaVersion"] != 1
            or not row.get("recipient") or row.get("participant") is not False):
        return None
    state = advice.get("state"), advice.get("reason")
    if (state == ("paused", "RETURN_TO_RUN") and row.get("active") is True and row.get("paused") is True
            and row.get("run")):
        return {"reason":"dungeon_paused", "retry_allowed":False,
                "nextAction":"已有场次暂停。核对原场次的返场资格，未确认本人资格不要重新开场或代人报名。"}
    if state != ("cooldown","DUNGEON_COOLDOWN") or row.get("active") is not False or row.get("run"):
        return None
    ms, clock = advice.get("retryAfterMs"), row.get("encounter")
    if (not isinstance(clock,dict) or clock.get("joinable") is not False
            or type(ms) is not int or not 0 < ms <= 86_400_000
            or not all(type(clock.get(key)) is int and clock[key] == ms for key in ("cooldownMs","reopensInMs"))):
        return None
    return {"reason":"site_cooldown", "retry_allowed":False, "retry_after_ms":ms,
            "nextAction":f"副本还要恢复 {(ms+999)//1000} 秒。先做别的事，到期后查一次状态，勿重复开场。"}


class ProgressGate:
    def __init__(self, journal, body_id):
        self.db = journal.db
        self.body_id = body_id
        with self.db:
            self.db.execute(
                "CREATE TABLE IF NOT EXISTS cortico_goal_progress ("
                "body TEXT NOT NULL, goal TEXT NOT NULL, evidence TEXT NOT NULL, "
                "last_terminal TEXT NOT NULL, consecutive INTEGER NOT NULL, PRIMARY KEY(body,goal))")

    def repeated(self, goal, evidence, terminal):
        if not terminal:
            return False
        stamp = json.dumps(evidence, sort_keys=True, separators=(",", ":"))
        row = self.db.execute(
            "SELECT evidence,last_terminal,consecutive FROM cortico_goal_progress WHERE body=? AND goal=?",
            (self.body_id, goal)).fetchone()
        count = 1
        if row and row[0] == stamp:
            count = row[2] + int(row[1] != terminal)
        with self.db:
            self.db.execute("INSERT INTO cortico_goal_progress VALUES (?,?,?,?,?) "
                            "ON CONFLICT(body,goal) DO UPDATE SET evidence=excluded.evidence,"
                            "last_terminal=excluded.last_terminal,consecutive=excluded.consecutive",
                            (self.body_id, goal, stamp, terminal, count))
        return count >= 2

    def inspect(self, kind, target, row):
        if kind == "exam":
            if row.get("state") in {"active", "ready", "passed"} and row.get("runId"):
                return {"reason": "original_exam_already_active", "nextAction": row.get("nextAction")}
            if row.get("examId") == target and row.get("state") == "interrupted" and row.get("reason") == "timeout":
                if self.repeated(kind+":"+target, row.get("practiceProofs", []), row.get("runId")):
                    return {"reason": "exam_repeated_without_new_proof", "nextAction":
                            "Complete a missing practical proof or choose another available objective."}
            return None
        step = row.get("nextStep") or (row.get("guidance") or {}).get("nextStep")
        if row.get("participant") is True or isinstance(step, dict) and step.get("kind") == "return_to_run":
            return {"reason": "resume_original_dungeon", "nextStep": step,
                    "nextAction": row.get("nextAction") or (row.get("guidance") or {}).get("nextAction")}
        if kind == "dungeon" and (blocked := unavailable_dungeon(row, target)):
            return blocked
        outcome = row.get("lastOutcome")
        reason = outcome.get("reason", outcome.get("endReason")) if isinstance(outcome, dict) else None
        if reason in ("return_grace_expired", "time_limit", "attempts_exhausted"):
            if self.repeated(kind+":"+target, [outcome.get("clearedRooms"), reason],
                             outcome.get("run") or str(outcome.get("endedAt", ""))):
                ended = outcome.get("endedAt")
                now = time.time() * 1000
                # Room progress can only change in the next run. Do not make
                # that progress a permanent prerequisite for starting it.
                if type(ended) in (int, float) and math.isfinite(ended) and 0 < ended <= now + 5000:
                    remaining = math.ceil(min(DUNGEON_REVIEW_MS, ended + DUNGEON_REVIEW_MS - now))
                    if remaining > 0:
                        return {"reason": "dungeon_repeated_without_progress", "retry_after_ms": remaining,
                                "nextAction": "Review the last failure and prepare or choose another objective. "
                                              "A new attempt is allowed after retry_after_ms; "
                                              "rereading this old outcome does not extend that time."}
        return None


def progression_intent(line):
    words = line.split()
    if words[-1:] == ["--json"]:
        words.pop()
    if len(words) == 5 and words[1:4] == ["guild", "exam", "start"] and IDENT.fullmatch(words[4]) and words[4] != "promotion":
        return ("exam", words[4], "/mycli guild exam status --json", "MC_GUILD_EXAM")
    if len(words) in (4, 5) and words[1:3] == ["dungeon", "start"] and IDENT.fullmatch(words[3]):
        return ("dungeon", words[3], f"/mycli dungeon status {words[3]} --json", "MC_SITE_DUNGEON_STATE")
    return None


async def progress_rows(body, line, tag):
    read = BodyAction(verb="command", request_id="qp_" + uuid4().hex, args={"line": line})
    result = await body.act(read)
    return list(_records(_stdout(result.text), tag)) if result.status == "completed" else []


def proof_ids(value):
    if not isinstance(value, list) or not all(isinstance(item, str) and IDENT.fullmatch(item) for item in value):
        return None
    return set(value)


async def exam_proofs(body, subject, row):
    historical = proof_ids(row.get("practiceProofs", []))
    if historical is None:
        return None, None
    if "currentPracticeProofs" in row:
        current = proof_ids(row["currentPracticeProofs"])
        return (sorted(historical | current), None) if current is not None else (None, None)

    requirements = row.get("requirements")
    missing = proof_ids(row.get("missingPracticeProofs", []))
    if not isinstance(requirements, dict) or requirements.get("primitive") != "native_lesson" \
            or requirements.get("reuseTraining") is not True or requirements.get("allProofs") is not True \
            or not missing:
        return sorted(historical), None
    definitions = proof_ids(requirements.get("proofs"))
    candidates = missing & TRAVERSAL_PROOFS & (definitions or set())
    if not candidates:
        return sorted(historical), None

    rows = await progress_rows(body, TRAVERSAL_STATUS, "MC_WORLD")
    if len(rows) != 1:
        return None, TRAVERSAL_STATUS
    practice = rows[0]
    steps = practice.get("steps")
    # Older practice replies omit subjectUuid. This reply is captured from the
    # read-only command on the same authenticated body as the scoped exam read.
    if practice.get("type") != "practice" or practice.get("source") != NATIVE_EVIDENCE \
            or practice.get("subjectUuid", subject) != subject or not isinstance(steps, list):
        return None, TRAVERSAL_STATUS
    for step in steps:
        if not isinstance(step, dict) or step.get("id") not in candidates or step.get("done") is not True:
            continue
        evidence = step.get("evidence")
        if not isinstance(evidence, dict) or evidence.get("source") != NATIVE_EVIDENCE \
                or type(evidence.get("at")) is not int or evidence["at"] <= 0:
            continue
        if step["id"] == "ladder_ascent":
            ascent = evidence.get("ascent")
            if type(ascent) not in (float, int) or not math.isfinite(ascent) or ascent < 3:
                continue
        historical.add(step["id"])
    return sorted(historical), None


def unavailable(request_id, line):
    return {"request_id": request_id, "status": "rejected", "terminal": True,
            "reason": "current_progress_unavailable", "dispatch_skipped": True, "next_safe_command": line}


async def inspect_progress(body, gate, request_id, intent):
    kind, target, line, tag = intent
    rows = await progress_rows(body, line, tag)
    if kind == "exam":
        rows = [row for row in rows if row.get("scope") == "self" and row.get("type") == "status"
                and row.get("subjectUuid") == gate.body_id]
    else:
        rows = [row for row in rows if row.get("id") == target]
    if len(rows) != 1:
        return unavailable(request_id, line)
    current = rows[0]
    inspected = current
    if kind == "exam" and current.get("examId") == target and current.get("state") == "interrupted" \
            and current.get("reason") == "timeout":
        proofs, fallback = await exam_proofs(body, gate.body_id, current)
        if proofs is None:
            return unavailable(request_id, fallback or line)
        inspected = {**current, "practiceProofs": proofs}
    refusal = gate.inspect(kind, target, inspected)
    return {"request_id": request_id, "status": "rejected", "terminal": True, "dispatch_skipped": True,
            "next_safe_command": line, "server_progress": current, **refusal} if refusal else None
