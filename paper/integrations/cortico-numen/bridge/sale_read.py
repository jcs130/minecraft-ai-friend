"""Read one confirmed native escrow ticket, never transact or infer a balance.

Optional local installation: the signed-off release contains recycling-source.json.
The game, not an agent, owns this path. No path argument is a tool input.
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
from pathlib import Path
import sqlite3

from agent_mc_harness.models import ActionReceipt
from fenced_walk import lease
from gameplay import command_transcript, gameplay_receipt
from goal_attempts import QUOTE_ID, RECYCLE_SALE, recycle_args, recycle_slot, slot_goal


def _plain(path, limit):
    if not path.is_absolute() or not path.is_file() or path.resolve(strict=True) != path:
        raise ValueError("invalid_local_source")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if not data or len(data) > limit:
        raise ValueError("invalid_local_receipt")
    return data.decode("ascii")


def _unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("duplicate_key")
    return dict(pairs)


def installation(port):
    spec = Path(__file__).resolve().with_name("recycling-source.json")
    if not spec.is_file():
        return None
    source = json.loads(_plain(spec, 4096), object_pairs_hook=_unique)
    scope = hashlib.sha256(f"{port.cfg['serverId']}\n{port.body}".encode()).hexdigest()
    root = Path(source["directory"])
    if (set(source) == {"schemaVersion", "directory", "scopeSha256"}
            and type(source["schemaVersion"]) is int and source["schemaVersion"] == 1
            and scope == source["scopeSha256"] and root.is_absolute()
            and not str(root).startswith(("\\\\", "//")) and ".." not in root.parts
            and root.name == "recycle-receipts"):
        return root


def _ticket(root, actor, quote, expected):
    # EconomyReceipts.hash and RewardJournal. Strict subset of Properties,
    # no backslash continuations, duplicate keys or extra reward entries.
    if not QUOTE_ID.fullmatch(actor) or not QUOTE_ID.fullmatch(quote):
        return False
    key = "recycle-" + quote
    file_id = hashlib.sha256(f"{actor}\n{key}\n1970-01-01T00:00:00Z".encode()).hexdigest()
    lines = _plain(root / actor / (file_id + ".properties"), 65536).splitlines()
    props = _unique([s.split("=", 1) for s in lines if s and not s.startswith("#")])
    escrow = props.pop("reward.0.definition")
    if (props != {"player": actor, "quest": key, "startedAt": r"1970-01-01T00\:00\:00Z",
                  "state": "COMPLETE", "reward.0": "APPLIED", "reward.1": "APPLIED",
                  "reward.1.definition": "CURRENCY\\:" + str(expected["price"])}
            or not escrow.startswith("ESCROW\\:")):
        return False
    # java.util.Properties.store escapes ':' and '=' in item data.
    raw = escrow[len("ESCROW\\:"):].replace("\\:", ":").replace("\\=", "=")
    if "\\" in raw:
        return False
    item = json.loads(raw, object_pairs_hook=_unique)
    count, slot, source = expected["quantity"], expected["slot"], expected["scope"]
    return (set(item) == {"source", "slot", "quantity", "balanceBefore", "originalStack"}
            and item["source"] == source and type(item["slot"]) is int
            and item["slot"] == slot - int(source == "chest")
            and type(item["quantity"]) is int and item["quantity"] == count
            and type(item["balanceBefore"]) in (int, float) and math.isfinite(item["balanceBefore"])
            and isinstance(item["originalStack"], str) and 0 < len(item["originalStack"]) <= 24000
            and bool(base64.b64decode(item["originalStack"], validate=True)))


def _matched(port, journal, actor, rid, reason):
    action, old = journal.action(actor, rid), journal.receipt(actor, rid)
    if (not old or old.request_id != rid or old.execution_id or old.retry_allowed
            or old.verb != "command" or old.data.get("reason") != reason or not action
            or action.request_id != rid or action.name is not None or action.verb != "command"
            or set(action.args) != {"line"} or not recycle_args(action.args["line"])):
        return None
    text = command_transcript(port, action)
    if not text or len(text) >= 4000 or "stderr:" in text:
        return None
    echo = 'numen_command_receipt = {command = "' + action.args["line"].strip() + '",'
    if text.count("numen_command_receipt = ") != 1 or echo not in text.partition("stdout:\n")[0]:
        return None
    sample = ActionReceipt(verb="command", status="completed", request_id=rid, terminal=True, text=text)
    if gameplay_receipt(action, sample, actor) == old:
        return action, old


def _sale(port, attempts, rid, root):
    journal, actor = attempts.journal, attempts.body_id
    matched = _matched(port, journal, actor, rid, "recycle_effect_unconfirmed")
    if not matched or matched[1].terminal or matched[1].status != "unknown":
        return None
    args = recycle_args(matched[0].args["line"])
    if len(args) != 2 or args[0] != "sell" or not QUOTE_ID.fullmatch(args[1]):
        return None
    quote = args[1]
    goal = RECYCLE_SALE + quote
    slot = attempts.original(goal)
    if not slot or slot[0] != rid or slot_goal(matched[0])[0] != goal:
        return None
    # Use only the original quote in the actor's immediately preceding
    # dispatches. Never search by nickname or a similar item.
    candidates = journal.db.execute(
        "SELECT id FROM dispatch WHERE body=? AND rowid<(SELECT rowid FROM dispatch WHERE body=? AND id=?) "
        "ORDER BY rowid DESC LIMIT 128", (actor, actor, rid))
    for (qid,) in candidates:
        action = journal.action(actor, qid)
        if not action or action.verb != "command":
            continue
        if slot_goal(action) == (goal, 0):
            return None
        old = journal.receipt(actor, qid)
        detail = ((old.data or {}).get("receipt") or {}) if old and isinstance(old.data, dict) else {}
        if not isinstance(detail, dict) or detail.get("quoteId") != quote:
            continue
        if (not _matched(port, journal, actor, qid, "recycle_quoted")
                or old.status != "completed" or not old.terminal or detail.get("sold") is not False
                or detail["action"] != "quote" or not recycle_slot(detail["scope"], detail["slot"])
                or type(detail["quantity"]) is not int or not 1 <= detail["quantity"] <= 64
                or type(detail["price"]) is not int or not 1 <= detail["price"] <= 2048
                or not _ticket(root, actor, quote, detail)):
            return None
        amount, price = detail["quantity"], detail["price"]
        return ActionReceipt(verb="command", status="completed", request_id=rid, terminal=True,
            text=f"原回收已核实，回收 {amount} 件，金币已入账 +{price}。无需再出售。",
            data={"kind": "gameplay_command", "reason": "recycle_sold",
                  "source": "original_escrow_ticket", "quoteRequestId": qid,
                  "receipt": {"type": "MC_ARENA_ECONOMY", "action": "sell",
                              "quoteId": quote, "quantity": amount, "earned": price, "sold": True}})


def reconcile_sale(port, attempts, request_id=None):
    """One original ID, or only the blocking head. Idempotent; no network."""
    journal, actor = attempts.journal, attempts.body_id
    try:
        fence = lease(port)
        if (not fence or port.body != actor or port.cfg["bodyId"] != actor
                or port.ledger.body != actor or port.action_journal is not journal):
            return None
        if not request_id:
            head = journal.db.execute("SELECT id,json_extract(receipt,'$.data.reason') FROM dispatch "
                                      "WHERE body=? ORDER BY rowid DESC LIMIT 1",
                                      (actor,)).fetchone()
            if not head or head[1] != "recycle_effect_unconfirmed":
                return None
            request_id = head[0]
        old = journal.receipt(actor, request_id)
        if (old and not old.terminal and old.status == "unknown" and old.verb == "command"
                and old.data.get("reason") == "recycle_effect_unconfirmed"
                and (root := installation(port)) and (proof := _sale(port, attempts, request_id, root))
                and lease(port) == fence and journal.receipt(actor, request_id) == old
                and proof == _sale(port, attempts, request_id, root) and lease(port) == fence):
            journal.settle(actor, proof)
            return proof
    except (OSError, RuntimeError, ValueError, TypeError, AttributeError, OverflowError,
            KeyError, IndexError, sqlite3.Error):
        return None
