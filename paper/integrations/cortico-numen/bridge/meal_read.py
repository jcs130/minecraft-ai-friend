"""Allow narrow, read-only inspections after a finished single meal, without settling it."""
import hashlib
import json
import re
import sqlite3

from fenced_walk import HOSTED_STOP, _stop, lease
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
    if not inspection(read) or not parent or not lease(port):
        return False
    try:
        body, journal, db = port.body, port.action_journal, port.ledger.db
        if port.ledger.body != body or port.cfg["bodyId"] != body:
            return False
        action, saved = journal.action(body, parent), journal.receipt(body, parent)
        if (action.request_id != parent or action.verb != "native" or action.name != SEQUENCE
                or saved.request_id != parent or saved.verb != SEQUENCE or saved.status != "unknown"
                or saved.terminal or saved.retry_allowed or saved.execution_id is not None
                or saved.data["reason"] != "step_not_verified" or saved.data["steps_completed"] != 0):
            return False
        step, = action.args["steps"]
        item, = saved.data["outcomes"]
        rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
        if (step["skill"] != "eat" or item["skill"] != "eat" or item["request_id"] != rid
                or item["status"] != "accepted" or read.request_id in (parent, rid)):
            return False
        child, receipt = journal.action(body, rid), journal.receipt(body, rid)
        if (child.name != EAT or child != compile_step(step, rid) or receipt.request_id != rid
                or receipt.verb != "native" or receipt.status != "accepted" or receipt.terminal
                or receipt.retry_allowed or not re.fullmatch(r"t[0-9]+", receipt.execution_id or "")):
            return False
        code = program("eat", child.args)
        signature = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        row = db.execute("SELECT rowid,epoch,task,fingerprint,status FROM calls WHERE body=? AND id=?",
                         (body, rid)).fetchone()
        if not row or tuple(row[2:]) != (receipt.execution_id, signature, "completed"):
            return False
        index, original = row[:2]
        if (not original or original in (port.task_connection, port.boot)
                or db.execute("SELECT COUNT(*) FROM calls WHERE body=? AND epoch=? AND task=?",
                              (body, original, receipt.execution_id)).fetchone()[0] != 1
                or db.execute("SELECT 1 FROM early_task_finishes WHERE request=?", (rid,)).fetchone()
                or db.execute("SELECT 1 FROM calls WHERE body=? AND epoch=? AND rowid>?",
                              (body, original, index)).fetchone()):
            return False
        stop = db.execute("SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed,c.fingerprint "
                          "FROM calls c LEFT JOIN hosted_stops s ON s.id=c.id "
                          "WHERE c.body=? AND c.rowid>? ORDER BY c.rowid LIMIT 1", (body, index)).fetchone()
        if not stop or stop[-1] != HOSTED_STOP or not _stop(port, stop[:6]):
            return False
        order = journal.db.execute("SELECT id FROM dispatch WHERE body=? AND rowid >= "
                                   "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid LIMIT 3",
                                   (body, body, parent)).fetchall()
        return [row[0] for row in order] == [parent, rid, stop[0]]
    except (KeyError, ValueError, TypeError, AttributeError, RuntimeError, sqlite3.Error, OSError):
        return False
