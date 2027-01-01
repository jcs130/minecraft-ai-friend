"""Reconcile a single stopped skill only to the extent proven by its original terminal."""
import hashlib
import json
from itertools import zip_longest
import re
import sqlite3

from fenced_walk import HOSTED_STOP, _stop, lease, native_idle
from goal_attempts import sequence_goal
from minecraft_skills import EAT, EXTENDED, SEQUENCE, compile_step
from toolkit import program
from extended_skills import DEFEATED_ONE, COMBAT_FINISHED, combat_task_evidence


def inspection(read):
    """No player command, arbitrary native action, peer lookup, or input beyond a fixed kind."""
    if not read:
        return False
    if read.verb == "inventory":
        return read.name is None and read.args == {}
    return (read.verb == "native" and read.name == "adventure_query"
            and read.args in ({"kind": "quest_status"}, {"kind": "party"}))


def finished_meal_read(port, parent, read):
    """Task completion is not proof of consumption. Never grant an actuator here."""
    proof = _finished(port, parent) if inspection(read) else None
    return bool(proof and read.request_id not in (parent, proof[1].request_id))


def _finished(port, parent, skill="eat", *, retiring=False):
    if not parent or not lease(port):
        return None
    try:
        body, journal, db = port.body, port.action_journal, port.ledger.db
        if port.ledger.body != body or port.cfg["bodyId"] != body:
            return None
        action, saved = journal.action(body, parent), journal.receipt(body, parent)
        if (action.request_id != parent or action.verb != "native" or action.name != SEQUENCE
                or saved.request_id != parent or saved.verb != SEQUENCE or saved.status != "unknown"
                or saved.terminal or saved.retry_allowed or saved.execution_id is not None
                or saved.data["reason"] != "step_not_verified" or saved.data["steps_completed"] != 0):
            return None
        step, = action.args["steps"]
        item, = saved.data["outcomes"]
        rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
        # A transport interruption can persist an unknown child before the
        # native task closes. Only the two-ledger retirement path can use that
        # evidence, never a shortcut around the ordinary inspection gate.
        interrupted = skill == "eat" and retiring and item["status"] == "unknown"
        expected = "accepted" if skill == "eat" and not interrupted else "unknown"
        if (skill not in ("eat", "find", "attack") or step["skill"] != skill or item["skill"] != skill
                or item["request_id"] != rid or item["status"] != expected):
            return None
        child, receipt = journal.action(body, rid), journal.receipt(body, rid)
        if (child != compile_step(step, rid) or receipt.request_id != rid
                or receipt.verb != "native" or receipt.status != item["status"] or receipt.terminal
                or receipt.retry_allowed or not re.fullmatch(r"t[0-9]+", receipt.execution_id or "")):
            return None
        if skill == "find":
            # Search can move the body. A finished path is not proof of finding the requested target.
            if (child.name != EXTENDED or child.args["method"] != "travel"
                    or child.args["arguments"]["operation"] != "find"
                    or item.get("effect") != receipt.data):
                return None
            code = program("travel", child.args["arguments"])
        elif skill == "attack":
            if (not retiring or child.name != EXTENDED or child.args["method"] != "inventory_actions"
                    or child.args["arguments"]["operation"] != "attack" or item.get("effect") != receipt.data):
                return None
            code = program("inventory_actions", child.args["arguments"])
        else:
            if child.name != EAT:
                return None
            code = program("eat", child.args)
        signature = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        row = db.execute("SELECT rowid,epoch,task,fingerprint,status FROM calls WHERE body=? AND id=?",
                         (body, rid)).fetchone()
        if not row or tuple(row[2:]) != (receipt.execution_id, signature, "completed"):
            return None
        index, original = row[:2]
        if (skill in ("find", "attack") or interrupted) and receipt.data != {"connection": original, "fingerprint": signature}:
            return None
        if (not original or original in (port.task_connection, port.boot)
                or db.execute("SELECT COUNT(*) FROM calls WHERE body=? AND epoch=? AND task=?",
                              (body, original, receipt.execution_id)).fetchone()[0] != 1
                or db.execute("SELECT 1 FROM early_task_finishes WHERE request=?", (rid,)).fetchone()
                or db.execute("SELECT 1 FROM calls WHERE body=? AND epoch=? AND rowid>?",
                              (body, original, index)).fetchone()):
            return None
        stop = db.execute("SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed,c.fingerprint "
                          "FROM calls c LEFT JOIN hosted_stops s ON s.id=c.id "
                          "WHERE c.body=? AND c.rowid>? ORDER BY c.rowid LIMIT 1", (body, index)).fetchone()
        if not stop or stop[-1] != HOSTED_STOP or not _stop(port, stop[:6]):
            return None
        order = journal.db.execute("SELECT id FROM dispatch WHERE body=? AND rowid >= "
                                   "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid LIMIT 3",
                                   (body, body, parent)).fetchall()
        if [row[0] for row in order] == [parent, rid, stop[0]]:
            return saved, receipt, action, original, signature, stop[0]
    except (KeyError, ValueError, TypeError, AttributeError, RuntimeError, sqlite3.Error, OSError):
        return None


def _confirmed_stop_tail(port, child_id, first_stop):
    """Compare every subsequent dispatch with a confirmed stop in the same order.

    A long outage can collect more than one page of stops. Never infer idleness
    from the last stop alone or silently ignore a row beyond a page limit.
    """
    body = port.body
    actions = port.action_journal.db.execute(
        "SELECT id FROM dispatch WHERE body=? AND rowid>"
        "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid",
        (body, body, child_id))
    calls = port.ledger.db.execute(
        "SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed,c.fingerprint "
        "FROM calls c LEFT JOIN hosted_stops s ON s.id=c.id WHERE c.body=? AND c.rowid>"
        "(SELECT rowid FROM calls WHERE body=? AND id=?) ORDER BY c.rowid",
        (body, body, child_id))
    proof = []
    for action, row in zip_longest(actions, calls):
        if (not action or not row or action[0] != row[0] or row[-1] != HOSTED_STOP
                or not _stop(port, row[:6])):
            return None
        proof.append(tuple(row))
    return tuple(proof) if proof and proof[0][0] == first_stop else None


def _pending_pair(port, skills, parent, skill):
    """The original and every dispatch after its stop must be unambiguous."""
    proof = _finished(port, parent, skill, retiring=True)
    if not proof:
        return None
    saved, child, action, epoch, fingerprint, stop_id = proof
    db, body = skills.journal.db, skills.body_id
    if (port.body != body or port.action_journal is not skills.journal or skills.latest != parent
            or skills.busy or skills.control.state() != "ready"):
        return None
    current = db.execute("SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.name')=? "
                         "ORDER BY rowid DESC LIMIT 1", (body, SEQUENCE)).fetchone()
    if not current or current[0] != parent or saved.data["outcomes"][0].get("text", "") != child.text[:240]:
        return None
    rid = child.request_id
    if skill in ("eat", "attack"):
        attempt = skills.attempts.original(sequence_goal(action.args["steps"]))
        if not attempt or attempt[0] != parent:
            return None
        if child.status == "unknown":
            if child.data != {"connection": epoch, "fingerprint": fingerprint}:
                return None
        elif child.data is not None and (not isinstance(child.data, dict) or child.data.get("id") != rid):
            return None
    elif sequence_goal(action.args["steps"]) is not None:
        return None  # A single find has no reusable goal slot. Match both journals and the exact tail below.
    native = port.ledger.get(rid, port.task_connection)
    if (not native or native["status"] != "completed" or native["execution_id"] != child.execution_id
            or native["data"] != {"connection": epoch, "fingerprint": fingerprint}
            or not isinstance(native["text"], str) or not native["text"].strip()
            or "QD_NPC_MEAL" in native["text"] or "QD_GOLDEN_APPLE" in native["text"]):
        return None  # Measured receipts belong to the ordinary result path.
    if skill == "find" and "QD_TOOLKIT_" in native["text"]:
        return None
    if skill == "attack" and native["text"] != DEFEATED_ONE:
        return None
    if skill in ("eat", "attack") and child.status == "unknown":
        # No other action may follow an interrupted skill. Verify
        # the exact stop chain again under the writer lock after native_idle.
        stops = _confirmed_stop_tail(port, rid, stop_id)
        return (proof, native, stops) if stops else None
    tail = db.execute("SELECT id FROM dispatch WHERE body=? AND rowid > "
                      "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid LIMIT 65",
                      (body, body, stop_id)).fetchall()
    if len(tail) > 64:
        return None
    for key, in tail:
        act, result = skills.journal.action(body, key), skills.journal.receipt(body, key)
        if (not act or not result or act.request_id != key or result.request_id != key
                or not result.terminal or result.status != "completed" or result.verb != act.verb
                or not (act.verb == "stop" or inspection(act))):
            return None
    if skill == "find":
        # No later command or inspection is allowed on the search path, only verified stops.
        stops = port.ledger.db.execute(
            "SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed,c.fingerprint "
            "FROM calls c LEFT JOIN hosted_stops s ON s.id=c.id WHERE c.body=? AND c.rowid>"
            "(SELECT rowid FROM calls WHERE body=? AND id=?) ORDER BY c.rowid LIMIT 66",
            (body, body, rid)).fetchall()
        if ([r[0] for r in stops] != [stop_id] + [r[0] for r in tail]
                or not all(r[-1] == HOSTED_STOP and _stop(port, r[:6]) for r in stops)):
            return None
    return proof, native, tuple(row[0] for row in tail)


async def reconcile_finished_meal(skills, owns):
    """Close only the verification failure on reattach. No dispatch, replay or goal credit."""
    return await _reconcile(skills, owns, "eat")


async def reconcile_finished_find(skills, owns):
    """Retire only a stopped single find on reattach. Never grant a goal or dispatch more work."""
    return await _reconcile(skills, owns, "find")


async def reconcile_finished_attack(skills, owns):
    """Only a verified one-target finish can close this single-step attack."""
    return await _reconcile(skills, owns, "attack")


async def _reconcile(skills, owns, skill):
    parent, port = skills.latest, skills.body.port
    if not parent or not owns() or skills.busy:
        return False
    generation = lease(port)
    pair = _pending_pair(port, skills, parent, skill) if generation else None
    if not pair or not await native_idle(port, generation):
        return False
    saved, child, _, _, _, _ = pair[0]
    explanation = "Native meal ended. Consumption unverified. Do not replay."
    reason = "meal_finished_consumption_unverified"
    evidence = dict(nativeStatus="completed", consumptionVerified=False, effectsPossible=True)
    if skill == "find":
        explanation = "Native search ended. Target unverified. Do not replay."
        reason = "find_finished_target_unverified"
        evidence = dict(nativeStatus="completed", targetVerified=False, effectsPossible=True)
    terminal = "failed"
    if skill == "attack":
        terminal, explanation = "completed", COMBAT_FINISHED
        reason = "original_combat_task_finished"
        evidence = combat_task_evidence(child.execution_id)
    item = {**saved.data["outcomes"][0], "status": terminal, "text": explanation,
            "effect": evidence, "previousStatus": child.status}
    final_parent = saved.model_copy(update=dict(status=terminal, terminal=True, text=explanation,
        data={**saved.data, "steps_completed": int(terminal == "completed"),
              "reason": reason, "outcomes": [item], "retry_allowed": False,
              "previousReason": saved.data["reason"]}))
    final_child = child.model_copy(update=dict(status=terminal, terminal=True, text=explanation,
        data={**evidence, "reason": reason, "originalReceipt": child.model_dump(mode="json")}))
    db = skills.journal.db
    if db.in_transaction:
        return False
    # These are two existing skill receipts. Commit both together, under the
    # writer lock, so a crash cannot leave a terminal child and a pending parent.
    with db:
        db.execute("BEGIN IMMEDIATE")
        if (not owns() or skills.body.port is not port or generation != lease(port)
                or _pending_pair(port, skills, parent, skill) != pair):
            return False
        for result in (final_child, final_parent):
            update = db.execute("UPDATE dispatch SET receipt=? WHERE body=? AND id=?",
                                (result.model_dump_json(), skills.body_id, result.request_id))
            if update.rowcount != 1:
                raise RuntimeError(f"{skill}_pair_not_current")
    return True


def _appetite_window(skills, steps):
    """Has a later, *measured* ordinary meal separated these two goals?

    Neither a new request ID, a changed menu nor elapsed time is evidence.
    Retain the previous named meal forever. The most recent separate nourish
    must have demonstrably consumed one item and restored satiety, after the
    old named task finished and before a fresh hunger observation.
    """
    from agent_mc_harness.body.numen import NPC_MEAL_LUA, PortResult, measured_meal
    from agent_mc_harness.models import ActionReceipt
    try:
        step, = steps
        if step.get("skill") != "eat" or set(step) != {"skill", "item"}:
            return None
        owner, journal, port = skills.body_id, skills.journal, skills.body.port
        if (port.body != owner or port.cfg["bodyId"] != owner or port.action_journal is not journal
                or port.ledger.body != owner or skills.control.state() != "ready" or skills.busy):
            return None
        key = sequence_goal(steps)
        parent = skills.attempts.original(key)[0]
        p = journal.action(owner, parent)
        r = journal.receipt(owner, parent)
        if (p.request_id != parent or p.verb != "native" or p.name != SEQUENCE
                or p.args != {"steps": steps} or r.request_id != parent or r.verb != SEQUENCE
                or r.data.get("steps_completed") != 0 or r.retry_allowed):
            return None
        rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
        entry, = r.data["outcomes"]
        child, old = journal.action(owner, rid), journal.receipt(owner, rid)
        if (child != compile_step(step, rid) or child.name != EAT or old.verb != "native"
                or old.request_id != rid or entry["request_id"] != rid or entry["skill"] != "eat"
                or entry["status"] != old.status or old.retry_allowed):
            return None
        if (r.status == "failed" and r.terminal and r.data.get("reason") == "meal_finished_consumption_unverified"
                and old.status == "failed" and old.terminal and old.data.get("effectsPossible") is True
                and old.data.get("consumptionVerified") is False):
            old = ActionReceipt.model_validate(old.data["originalReceipt"])
        elif not (r.status == old.status == "unknown" and not r.terminal and not old.terminal
                  and r.data.get("reason") == "step_not_verified"):
            return None
        digest = lambda code: hashlib.sha256(json.dumps(["lua", {"code":code}], sort_keys=True).encode()).hexdigest()
        db = port.ledger.db
        idx, epoch, task, sig, state = db.execute(
            "SELECT rowid,epoch,task,fingerprint,status FROM calls WHERE id=? AND body=?", (rid,owner)).fetchone()
        if (old.request_id != rid or old.status != "unknown" or old.terminal or old.verb != "native"
                or state != "completed" or old.execution_id not in (None, task)
                or not re.fullmatch(r"t[0-9]+", task or "") or not epoch
                or epoch in (port.task_connection, port.boot)
                or sig != digest(program("eat", child.args))
                or old.data != {"connection":epoch,"fingerprint":sig}
                or db.execute("SELECT COUNT(*) FROM calls WHERE body=? AND epoch=? AND task=?",
                              (owner,epoch,task)).fetchone()[0] != 1
                or db.execute("SELECT 1 FROM early_task_finishes WHERE request=?", (rid,)).fetchone()):
            return None
        # A newer unverified or failed meal must not be skipped in favour
        # of an older successful one. The two durable orderings must agree.
        latest = journal.db.execute(
            "SELECT id FROM dispatch WHERE body=? AND rowid>(SELECT rowid FROM dispatch WHERE body=? AND id=?) "
            "AND json_extract(action,'$.name') IN (?, 'nourish') ORDER BY rowid DESC LIMIT 1",
            (owner,owner,rid,EAT)).fetchone()
        meal_id = latest[0]
        meal, result = journal.action(owner,meal_id), journal.receipt(owner,meal_id)
        if (meal.name != "nourish" or meal.verb != "native" or meal.request_id != meal_id or meal.args
                or result.request_id != meal_id or result.verb != "native" or not result.terminal
                or result.status != "completed" or result.data.get("id") != meal_id or result.execution_id):
            return None
        n, sig, status, text, execution = db.execute(
            "SELECT rowid,fingerprint,status,text,task FROM calls WHERE body=? AND id=?", (owner,meal_id)).fetchone()
        if (n <= idx or status != "completed" or sig != digest(NPC_MEAL_LUA) or execution
                or text.count("QD_NPC_MEAL ") != 1):
            return None
        verified = measured_meal(PortResult(status,text))
        if (verified.status == "completed" and verified.data["meal"] == result.data.get("meal")
                and verified.data["meal"]["hungerAfter"] >= 18):
            return parent, meal_id
    except (KeyError, TypeError, ValueError, AttributeError, IndexError, RuntimeError, sqlite3.Error):
        return None


async def fresh_appetite(skills, request_id, steps, can_submit):
    """A bounded observation only. Never choose a meal or send an eat command."""
    from datetime import datetime, timezone
    import asyncio
    import math
    if (not can_submit or not can_submit() or skills.journal.action(skills.body_id, request_id) is not None
            or not (proof := _appetite_window(skills, steps))):
        return None
    port = skills.body.port
    generation = lease(port)
    if not generation:
        return None
    try:
        def head():
            return skills.journal.db.execute(
                "SELECT id FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 1",
                (skills.body_id,)).fetchone()
        revision = head()
        if not revision:
            return None
        started = datetime.now(timezone.utc)
        async with asyncio.timeout(3):
            snapshot = await skills.body.snapshot()
            scope = skills.body.observation_scope(snapshot)
            native_sample = snapshot.raw["facts"]["sampledAt"]
            if (type(snapshot.raw["facts"]["food"]) not in (int, float)
                    or snapshot.raw["facts"]["food"] != snapshot.food
                    or type(snapshot.raw["facts"]["health"]) not in (int, float)
                    or snapshot.raw["facts"]["health"] != snapshot.health
                    or type(native_sample) is not int or native_sample < int(started.timestamp() * 1000)
                    or native_sample > int(snapshot.sampled_at.timestamp() * 1000)
                    or snapshot.life_state != "alive" or type(snapshot.food) not in (float, int)
                    or not 0 <= snapshot.food <= 14 or int(snapshot.food) != snapshot.food
                    or type(snapshot.health) not in (float, int)
                    or not math.isfinite(snapshot.health) or snapshot.health <= 0):
                return None
            idle = await native_idle(port, generation)
        now = datetime.now(timezone.utc)
        if (idle and idle["worldKey"] == scope["worldKey"] and port is skills.body.port
                and started <= snapshot.sampled_at <= now and (now-started).total_seconds() <= 3
                and can_submit() and lease(port) == generation and head() == revision
                and proof == _appetite_window(skills, steps)):
            return proof[0]
    except (KeyError, ValueError, TypeError, AttributeError, TimeoutError, RuntimeError, OSError, sqlite3.Error):
        return None
