"""Read-only fencing for a stopped, single-step block use. Never infer a block/teleport change."""
import hashlib
import json
import sqlite3

from fenced_walk import HOSTED_STOP, _stop, lease
from minecraft_skills import SEQUENCE, USE, compile_step
from toolkit import at, program


def use_conflict(port, parent, rid, *, steps=()):
    """Block blindly re-clicking the exact coordinate of the currently active unconfirmed use."""
    targets = []
    for step in steps:
        if isinstance(step, dict) and step.get("skill") == "use":
            pos = step.get("at")
            if isinstance(pos, (list, tuple)) and len(pos) == 3:
                targets.append((pos[0], pos[1], pos[2]))
    if not targets:
        return None
    try:
        info = _unconfirmed_single_use(port, parent)
    except (KeyError, AttributeError, ValueError, TypeError, sqlite3.Error, RuntimeError):
        info = None
    if not info:
        return None
    orig_rid = info[0]
    child = port.action_journal.action(port.body, orig_rid)
    try:
        args = child.args or {}
        coords = (args["x"], args["y"], args["z"])
    except (AttributeError, ValueError, TypeError, KeyError):
        coords = None
    if coords is None or coords in targets:
        return dict(
            request_id=rid, status="rejected", terminal=True, dispatch_skipped=True, retry_allowed=False,
            reason="use_effect_unverified", original_request_id=orig_rid,
            nextCheck="上次交互该方块的效果未核实。不要重复点击同一坐标，请先观察当前位置与状态再选择其他行动。",
        )
    return None


def _unconfirmed_single_use(port, parent):
    journal, body = port.action_journal, port.body
    if not lease(port) or port.ledger.body != body or not parent:
        return None
    action, saved = journal.action(body, parent), journal.receipt(body, parent)
    if (not action or action.request_id != parent or action.name != SEQUENCE or action.verb != "native"
            or not saved or saved.verb != SEQUENCE or saved.request_id != parent or saved.terminal
            or saved.status != "unknown" or saved.retry_allowed or saved.execution_id is not None):
        return None
    steps = action.args.get("steps")
    if not isinstance(steps, list) or len(steps) != 1 or not isinstance(steps[0], dict) or steps[0].get("skill") != "use":
        return None
    rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
    data = saved.data if isinstance(saved.data, dict) else {}
    outcomes = data.get("outcomes")
    if (data.get("reason") != "step_not_verified" or data.get("steps_completed") != 0
            or not isinstance(outcomes, list) or len(outcomes) != 1
            or outcomes[0].get("skill") != "use" or outcomes[0].get("request_id") != rid
            or outcomes[0].get("status") != "unknown"):
        return None
    child, result = journal.action(body, rid), journal.receipt(body, rid)
    if (not child or child.name != USE or child != compile_step(steps[0], rid)
            or not result or result.request_id != rid or result.verb != child.verb or result.retry_allowed
            or result.terminal or result.status != "unknown" or result.execution_id is not None
            or not isinstance(result.data, dict) or result.data.get("reason") != "native_rpc_unconfirmed"):
        return None
    code = program("use", {"at": at(child.args)})
    expected = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
    db = port.ledger.db
    row = db.execute("SELECT rowid,epoch,fingerprint,task,status FROM calls WHERE body=? AND id=?",
                     (body, rid)).fetchone()
    if not row or row[2:] != (expected, None, "unknown"):
        return None
    index, original_epoch = row[:2]
    if (not original_epoch
            or db.execute("SELECT 1 FROM early_task_finishes WHERE request=?", (rid,)).fetchone()
            or db.execute("SELECT 1 FROM calls WHERE body=? AND epoch=? AND rowid>?",
                          (body, original_epoch, index)).fetchone()):
        return None
    return rid, index, original_epoch


def use_fence_stop_id(port, parent):
    """Return a deterministic stop request ID if a single unconfirmed use is still at the journal head."""
    try:
        info = _unconfirmed_single_use(port, parent)
        if not info:
            return None
        rid, index, _ = info
        journal, body = port.action_journal, port.body
        head = journal.db.execute("SELECT id FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 1",
                                  (body,)).fetchone()
        if not head or head[0] != rid:
            return None
        if port.ledger.db.execute("SELECT 1 FROM calls WHERE body=? AND rowid>?", (body, index)).fetchone():
            return None
        stop_id = "fstop_" + hashlib.sha256(f"use-fence:{rid}".encode()).hexdigest()[:24]
        if journal.action(body, stop_id) is not None:
            return None
        return stop_id
    except (KeyError, AttributeError, ValueError, TypeError, sqlite3.Error, RuntimeError):
        return None


def stopped_use(port, parent):
    """Prove a confirmed server stop fenced the unconfirmed single use. Still require fresh native idle."""
    try:
        info = _unconfirmed_single_use(port, parent)
        if not info:
            return False
        rid, index, original_epoch = info
        journal, body = port.action_journal, port.body
        db = port.ledger.db
        stop = db.execute("SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed,c.fingerprint "
                          "FROM calls c LEFT JOIN hosted_stops s ON s.id=c.id "
                          "WHERE c.body=? AND c.rowid>? ORDER BY c.rowid LIMIT 1", (body, index)).fetchone()
        if not stop or stop[-1] != HOSTED_STOP:
            return False
        stop_pair = _stop(port, stop[:6])
        if not stop_pair:
            return False
        stop_boot, pause_epoch = stop_pair
        # Require either a new task window/boot OR a strictly later epoch on the same boot after the confirmed pause.
        fenced_window = (
            original_epoch != port.task_connection
            or (stop_boot == port.boot and type(port.epoch) is int and port.epoch > pause_epoch)
        )
        if not fenced_window:
            return False
        order = journal.db.execute("SELECT id FROM dispatch WHERE body=? AND rowid >= "
                                   "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid LIMIT 3",
                                   (body, body, parent)).fetchall()
        return [row[0] for row in order] == [parent, rid, stop[0]]
    except (KeyError, AttributeError, ValueError, TypeError, sqlite3.Error, RuntimeError):
        return False
