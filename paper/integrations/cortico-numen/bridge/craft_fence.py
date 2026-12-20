"""Read-only fencing for a stopped, single-step recipe. Never infer an item change."""
import hashlib
import json
import sqlite3

from fenced_walk import HOSTED_STOP, _stop, lease
from gameplay import _craft_code, _craft_parameters
from minecraft_skills import CRAFT, SEQUENCE, compile_step


def unresolved(journal, body):
    # Search the original child, not just the last sequence. A later unrelated
    # sequence, a different count or a restart cannot make a recipe safe to retry.
    return tuple(row[0] for row in journal.db.execute(
        "SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.name')=? "
        "AND (json_extract(receipt,'$.terminal') IS NOT 1 OR json_extract(receipt,'$.status')='unknown') "
        "ORDER BY rowid", (body, CRAFT)))


def craft_conflict(journal, body, rid, *, steps=(), verb=None):
    if verb not in {"craft", "craft_torches", CRAFT} and not any(
            isinstance(step, dict) and step.get("skill") == "craft" for step in steps):
        return None
    pending = unresolved(journal, body)
    if pending:
        return dict(request_id=rid, status="rejected", terminal=True, dispatch_skipped=True, retry_allowed=False,
                    reason="craft_effect_unverified", original_request_id=pending[0],
                    nextCheck="上次制作的材料和产出未核实。只查原单，不要重新制作。可以先探索或联络队友。")


def independent_recipe(port, pending_child, steps):
    """Check only an unrelated, explicit recipe. This is not permission to replay or evidence of production."""
    try:
        if (not isinstance(steps, list) or len(steps) != 1 or not isinstance(steps[0], dict)
                or steps[0].get("skill") != "craft"
                or set(steps[0]) - {"skill", "item", "count", "useNearbyTable"}):
            return False
        candidate = compile_step(steps[0], "recipe_validation_only")
        if candidate.name != CRAFT:
            return False
        recipe, _ = _craft_parameters(candidate.args)
        journal, body = port.action_journal, port.body
        if unresolved(journal, body) != (pending_child,):
            return False
        # Only the immediate single-step parent with the deterministic child
        # and the original acknowledged stop can prove this actuator stopped.
        row = journal.db.execute(
            "SELECT id FROM dispatch WHERE body=? AND rowid < "
            "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid DESC LIMIT 1",
            (body, body, pending_child)).fetchone()
        if not row or not stopped_recipe(port, row[0]):
            return False
        original, _ = _craft_parameters(journal.action(body, pending_child).args)
        return (recipe.startswith("minecraft:") and original.startswith("minecraft:")
                and recipe != original)
    except (KeyError, AttributeError, ValueError, TypeError, sqlite3.Error, RuntimeError):
        return False


def stopped_recipe(port, parent):
    """Prove a different boot and an acknowledged stop. Still require fresh native idle."""
    try:
        return _stopped_recipe(port, parent)
    except (KeyError, AttributeError, ValueError, TypeError, sqlite3.Error, RuntimeError):
        return False


def _stopped_recipe(port, parent):
    journal, body = port.action_journal, port.body
    if not lease(port) or port.ledger.body != body or not parent:
        return False
    action, saved = journal.action(body, parent), journal.receipt(body, parent)
    if (not action or action.request_id != parent or action.name != SEQUENCE or action.verb != "native"
            or not saved or saved.verb != SEQUENCE or saved.request_id != parent or saved.terminal
            or saved.status != "unknown" or saved.retry_allowed or saved.execution_id is not None):
        return False
    steps = action.args["steps"]
    rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
    data = saved.data
    outcomes = data["outcomes"]
    if (len(steps) != 1 or steps[0]["skill"] != "craft" or data["reason"] != "step_not_verified"
            or data["steps_completed"] != 0 or len(outcomes) != 1 or outcomes[0]["skill"] != "craft"
            or outcomes[0]["request_id"] != rid or outcomes[0]["status"] != "unknown"):
        return False
    child, result = journal.action(body, rid), journal.receipt(body, rid)
    if (not child or child.name != CRAFT or child != compile_step(steps[0], rid)
            or not result or result.request_id != rid or result.verb != child.verb or result.retry_allowed
            or result.terminal or result.status != "unknown" or result.execution_id is not None
            or result.data.get("reason") != "native_rpc_unconfirmed" or unresolved(journal, body) != (rid,)):
        return False
    recipe, count = _craft_parameters(child.args)
    code = _craft_code(recipe, count, close_after=True, use_nearby_table=child.args.get("useNearbyTable", False))
    expected = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
    db = port.ledger.db
    row = db.execute("SELECT rowid,epoch,fingerprint,task,status FROM calls WHERE body=? AND id=?",
                     (body, rid)).fetchone()
    if not row or row[2:] != (expected, None, "unknown"):
        return False
    index, original_boot = row[:2]
    # Only the initial task window is supported. No guess for a resumed window.
    if (not original_boot or ":" in original_boot or original_boot == port.boot
            or original_boot == port.task_connection
            or db.execute("SELECT 1 FROM early_task_finishes WHERE request=?", (rid,)).fetchone()
            or db.execute("SELECT 1 FROM calls WHERE body=? AND epoch=? AND rowid>?",
                          (body, original_boot, index)).fetchone()):
        return False
    stop = db.execute("SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed,c.fingerprint "
                      "FROM calls c LEFT JOIN hosted_stops s ON s.id=c.id "
                      "WHERE c.body=? AND c.rowid>? ORDER BY c.rowid LIMIT 1", (body, index)).fetchone()
    if not stop or stop[-1] != HOSTED_STOP or _stop(port, stop[:6]) != (original_boot, 3):
        return False
    order = journal.db.execute("SELECT id FROM dispatch WHERE body=? AND rowid >= "
                               "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid LIMIT 3",
                               (body, body, parent)).fetchall()
    return [row[0] for row in order] == [parent, rid, stop[0]]
