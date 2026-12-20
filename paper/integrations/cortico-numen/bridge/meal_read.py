"""Reconcile a fenced native meal without equating termination with consumption."""
import hashlib
import json
import re
import sqlite3

from fenced_walk import HOSTED_STOP, _stop, lease, native_idle
from goal_attempts import sequence_goal
from minecraft_skills import EAT, SEQUENCE, compile_step
from toolkit import program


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


def _finished(port, parent):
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
        if (step["skill"] != "eat" or item["skill"] != "eat" or item["request_id"] != rid
                or item["status"] != "accepted"):
            return None
        child, receipt = journal.action(body, rid), journal.receipt(body, rid)
        if (child.name != EAT or child != compile_step(step, rid) or receipt.request_id != rid
                or receipt.verb != "native" or receipt.status != "accepted" or receipt.terminal
                or receipt.retry_allowed or not re.fullmatch(r"t[0-9]+", receipt.execution_id or "")):
            return None
        code = program("eat", child.args)
        signature = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        row = db.execute("SELECT rowid,epoch,task,fingerprint,status FROM calls WHERE body=? AND id=?",
                         (body, rid)).fetchone()
        if not row or tuple(row[2:]) != (receipt.execution_id, signature, "completed"):
            return None
        index, original = row[:2]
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


def _pending_pair(port, skills, parent):
    """The original and every dispatch after its stop must be unambiguous."""
    proof = _finished(port, parent)
    if not proof:
        return None
    saved, child, action, epoch, fingerprint, stop_id = proof
    db, body = skills.journal.db, skills.body_id
    if (port.body != body or port.action_journal is not skills.journal or skills.latest != parent
            or skills.busy or skills.control.state() != "ready"):
        return None
    current = db.execute("SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.name')=? "
                         "ORDER BY rowid DESC LIMIT 1", (body, SEQUENCE)).fetchone()
    attempt = skills.attempts.original(sequence_goal(action.args["steps"]))
    if not current or current[0] != parent or not attempt or attempt[0] != parent:
        return None
    rid = child.request_id
    if (child.data is not None and (not isinstance(child.data, dict) or child.data.get("id") != rid)
            or saved.data["outcomes"][0].get("text", "") != child.text[:240]):
        return None
    native = port.ledger.get(rid, port.task_connection)
    if (not native or native["status"] != "completed" or native["execution_id"] != child.execution_id
            or native["data"] != {"connection": epoch, "fingerprint": fingerprint}
            or not isinstance(native["text"], str) or not native["text"].strip()
            or "QD_NPC_MEAL" in native["text"] or "QD_GOLDEN_APPLE" in native["text"]):
        return None  # Measured receipts belong to the ordinary result path.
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
    return proof, native, tuple(row[0] for row in tail)


async def reconcile_finished_meal(skills, owns):
    """Close only the verification failure on reattach. No dispatch, replay or goal credit."""
    parent, port = skills.latest, skills.body.port
    if not parent or not owns() or skills.busy:
        return False
    generation = lease(port)
    pair = _pending_pair(port, skills, parent) if generation else None
    if not pair or not await native_idle(port, generation):
        return False
    saved, child, _, _, _, _ = pair[0]
    explanation = "Native meal ended. Consumption unverified. Do not replay."
    reason = "meal_finished_consumption_unverified"
    evidence = dict(nativeStatus="completed", consumptionVerified=False, effectsPossible=True)
    item = {**saved.data["outcomes"][0], "status": "failed", "text": explanation,
            "effect": evidence, "previousStatus": child.status}
    final_parent = saved.model_copy(update=dict(status="failed", terminal=True, text=explanation,
        data={**saved.data, "reason": reason, "outcomes": [item], "retry_allowed": False,
              "previousReason": saved.data["reason"]}))
    final_child = child.model_copy(update=dict(status="failed", terminal=True, text=explanation,
        data={**evidence, "reason": reason, "originalReceipt": child.model_dump(mode="json")}))
    db = skills.journal.db
    if db.in_transaction:
        return False
    # These are two existing skill receipts. Commit both together, under the
    # writer lock, so a crash cannot leave a terminal child and a pending parent.
    with db:
        db.execute("BEGIN IMMEDIATE")
        if (not owns() or skills.body.port is not port or generation != lease(port)
                or _pending_pair(port, skills, parent) != pair):
            return False
        for result in (final_child, final_parent):
            update = db.execute("UPDATE dispatch SET receipt=? WHERE body=? AND id=?",
                                (result.model_dump_json(), skills.body_id, result.request_id))
            if update.rowcount != 1:
                raise RuntimeError("meal_pair_not_current")
    return True
