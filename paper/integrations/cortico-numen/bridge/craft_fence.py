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
        result = dict(request_id=rid, status="rejected", terminal=True, dispatch_skipped=True, retry_allowed=False,
                      reason="craft_effect_unverified", original_request_id=pending[0],
                      nextCheck="原制作效果未知。不要重做或循环查单；换独立的探索、交流或休息。")
        if len(pending) == 1:
            try:
                old, _ = _craft_parameters(journal.action(body, pending[0]).args)
            except (AttributeError, TypeError, ValueError, KeyError):
                return result
            if old in _DISTINCT_OUTPUTS:
                result["heldRecipeId"] = old
                if verb == "craft" or len(steps) > 1:
                    result["nextCheck"] += ("若背包核实另缺不同产物，可单独选择 numen_do 的一步 craft"
                                            "（item、count），须经原生停手和空闲复查。被拒后不要换入口反复试。")
        return result


# Only standard exact-output recipes. No alternate recipes, custom aliases,
# manual grids, mixed queues or implicit crafting of missing prerequisites.
# This is a *restriction* on recovery. It never restricts ordinary crafting.
# Material chains must also be resumable: the stick recipe depends on planks,
# and in turn the tool depends on sticks. These are exact vanilla 1.21.1 IDs,
# not a suffix rule. E.g. stick_from_bamboo is not a separate output.
_WOODS = ("oak", "spruce", "birch", "jungle", "acacia", "dark_oak",
          "mangrove", "cherry", "crimson", "warped", "bamboo")
_DISTINCT_OUTPUTS = frozenset("minecraft:" + item for item in (
    *(wood + "_" + product for wood in _WOODS
      for product in ("planks", "slab", "stairs", "door", "trapdoor", "fence", "fence_gate",
                      "button", "pressure_plate", "sign", "hanging_sign")),
    *(colour + "_bed" for colour in ("white", "orange", "magenta", "light_blue", "yellow", "lime",
                                     "pink", "gray", "light_gray", "cyan", "purple", "blue",
                                     "brown", "green", "red", "black")),
    "campfire", "lantern", "barrel", "paper", "book", "bookshelf", "iron_bars", "glass_pane",
    "cobblestone_slab", "cobblestone_stairs", "stone_bricks", "stone_brick_stairs", "stone_brick_slab",
    "crafting_table", "stick", "torch", "bread", "furnace", "chest", "ladder",
    "shield", "bucket", "bow", "arrow", "shears", "bowl", "fishing_rod",
    *(material + "_" + tool for material in ("wooden", "stone", "iron", "golden", "diamond")
      for tool in ("sword", "axe", "pickaxe", "hoe", "shovel")),
))


def independent_recipe(port, steps):
    """Return a pin, never permission to dispatch. Must also re-prove local and native idle."""
    if not (isinstance(steps, list) and len(steps) == 1 and isinstance(steps[0], dict)
            and steps[0].get("skill") == "craft" and not set(steps[0]) - {
                "skill", "item", "count", "useNearbyTable"}):
        return None
    try:
        proposed = compile_step(steps[0], "recipe_check_01")
        new, count = _craft_parameters(proposed.args)
        if proposed.name != CRAFT or new not in _DISTINCT_OUTPUTS:
            return None
        journal, body = port.action_journal, port.body
        rid, = unresolved(journal, body)
        original = journal.action(body, rid)
        old, _ = _craft_parameters(original.args)
        if old not in _DISTINCT_OUTPUTS or old == new:
            return None
        # _stopped_recipe re-derives the child ID, recompiles the original Lua
        # and checks the first subsequent stop in BOTH ledgers.
        row = journal.db.execute(
            "SELECT id FROM dispatch WHERE body=? AND rowid < "
            "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid DESC LIMIT 1",
            (body, body, rid)).fetchone()
        generation = lease(port)
        if not generation or not row or not stopped_recipe(port, row[0]):
            return None
        head = journal.db.execute("SELECT MAX(rowid) FROM dispatch WHERE body=?", (body,)).fetchone()[0]
        return (generation, head, row[0], rid, old, new, count, proposed.args.get("useNearbyTable"))
    except (KeyError, AttributeError, ValueError, TypeError, sqlite3.Error, RuntimeError):
        return None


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
