"""Keep a confirmed actuator stop separate from proof of reaching a destination."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import sqlite3

from agent_mc_harness.body.hosted_mcp import HostedMcpPort
from agent_mc_harness.body.native_tasks import HOSTED_STOP, background_task
from minecraft_skills import DIRECT_WALK, bounded_goto_code, validate_column


class UnresolvedColumns:
    """Keep a restart from turning an unconfirmed column into a new-ID retry."""
    def __init__(self, journal, body):
        self.journal, self.body = journal, body
        self.pending = {rid for rid, in journal.db.execute(
            "SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.name')=? "
            "AND json_extract(action,'$.args.column')=1 "
            "AND (json_extract(receipt,'$.terminal') IS NOT 1 OR json_extract(receipt,'$.status')='unknown')",
            (body, DIRECT_WALK))}

    def conflict(self, target):
        validate_column(target)
        for rid in sorted(self.pending):
            receipt = self.journal.receipt(self.body, rid)
            if receipt and receipt.terminal and receipt.status != "unknown":
                self.pending.discard(rid)
                continue
            original = self.journal.action(self.body, rid)
            if not original or original.request_id != rid or original.verb != "move" or original.name != DIRECT_WALK:
                return rid
            validate_column(original.args)
            if (target["dimension"] == original.args["dimension"]
                    and max(abs(target[k] - original.args[k]) for k in ("x", "z")) <= 4):
                return rid
        return None


class CorticoHostedPort(HostedMcpPort):
    def _snapshot_matches(self, value, mode):
        return (value.get("serverId") == self.cfg["serverId"] and value.get("ready") is True
                and type(value.get("epoch")) is int and self._confirmed(value, mode, self.owned_epoch))

    async def _drain_stopped(self):
        """Read finishes before a failed sibling RPC can strand the previous window."""
        connection, epoch = self.task_connection, self.owned_epoch

        def paused():
            return (self.attached and not self.lost and not self.transport_recovering
                    and self.owned_epoch == self.epoch == epoch and self.lease_mode == "paused"
                    and self.task_connection == connection)

        if not paused() or not self.ledger.pending(connection):
            return
        # halt/close already owns control_lock and the pause is acknowledged.
        # Keep the original four-second budget. Reserve time for a second
        # snapshot in case the finish was published after the first lookup.
        deadline = asyncio.get_running_loop().time() + 4
        async with asyncio.timeout_at(deadline):
            for delay in (0, .1, .25, .5):
                if delay:
                    await asyncio.sleep(delay)
                if not paused():
                    return
                try:
                    async with asyncio.timeout(.75):
                        snapshot = await self.rpc("observe")
                except (TimeoutError, ConnectionError, RuntimeError):
                    continue
                if not paused() or not self._snapshot_matches(snapshot, "paused"):
                    return
                self._record_finishes(self._inbox(snapshot))
                if delay == 0:
                    for request in self.ledger.pending(connection):
                        if not paused() or asyncio.get_running_loop().time() >= deadline - 1.25:
                            break
                        try:
                            async with asyncio.timeout(.5):
                                await self.result(request)
                        except (TimeoutError, ConnectionError, RuntimeError, ValueError):
                            # This call stays unresolved. A different task may
                            # still have a unique finish in the original inbox.
                            continue
                if not self.ledger.pending(connection):
                    return


def _stop(port, row):
    if not row:
        return None
    rid, connection, status, boot, epoch, confirmed = row
    if (not boot or type(epoch) is not int or epoch < 1 or confirmed != 1
            or connection != f"{boot}:{epoch}" or status != "completed"):
        return None
    journal = port.action_journal
    act = journal.action(port.body, rid)
    receipt = journal.receipt(port.body, rid)
    if (act and act.verb == "stop" and act.request_id == rid and receipt and receipt.verb == "stop"
            and receipt.request_id == rid and receipt.terminal and receipt.status == "completed"
            and receipt.data == {"fingerprint": HOSTED_STOP, "connection": connection}):
        return boot, epoch
    return None


def fenced_launch(port, action):
    """Read both local ledgers. Require the exact original walk between consecutive confirmed pauses."""
    if action.verb != "move" or action.name != DIRECT_WALK or action.args.get("column") is not True:
        return None
    rid, body, journal = action.request_id, port.body, port.action_journal
    if not journal or journal.action(body, rid) != action or port.ledger.body != body:
        return None
    receipt = journal.receipt(body, rid)
    if (not receipt or receipt.request_id != rid or receipt.verb != "move" or receipt.terminal
            or receipt.status != "unknown" or receipt.retry_allowed):
        return None
    db = port.ledger.db
    row = db.execute("SELECT epoch,task,text FROM calls WHERE body=? AND id=? AND status='accepted'",
                     (body, rid)).fetchone()
    if not row:
        return None
    connection, task, launch = row
    if (not connection or connection == port.task_connection or not task or not isinstance(launch, str)
            or not re.match(r"The script stopped at line \d+ \(numen_hosted\.move\.walk_only\)", launch)
            or background_task(launch) != task or receipt.execution_id not in (None, task)):
        return None
    code = bounded_goto_code(action.args, direct=True)
    signature = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
    if (receipt.data != {"fingerprint": signature, "connection": connection}
            or port.ledger.get(rid, connection)["data"] != receipt.data):
        return None
    # Every call in this task window must be inside the same two stops.
    # Numbers like t1 can repeat across windows and are never global IDs.
    first, last, matches = db.execute(
        "SELECT MIN(rowid),MAX(rowid),SUM(task=?) FROM calls WHERE body=? AND epoch=?",
        (task, body, connection)).fetchone()
    if matches != 1:
        return None
    stops = ("SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed FROM calls c "
             "LEFT JOIN hosted_stops s ON s.id=c.id WHERE c.body=? AND c.fingerprint=? AND c.rowid")
    before = _stop(port, db.execute(stops + "<? ORDER BY c.rowid DESC LIMIT 1",
                                   (body, HOSTED_STOP, first)).fetchone())
    after = _stop(port, db.execute(stops + ">? ORDER BY c.rowid LIMIT 1",
                                  (body, HOSTED_STOP, last)).fetchone())
    if (not before or after != (before[0], before[1] + 2)
            or db.execute("SELECT 1 FROM calls WHERE body=? AND rowid BETWEEN ? AND ? AND epoch IS NOT ?",
                          (body, first, last, connection)).fetchone()):
        return None
    return task, launch


async def walk_occupancy(port, action, receipt):
    """Optional live result annotation, never a journal update or license to retry."""
    if (action.name != DIRECT_WALK or not action.args.get("column") or receipt.request_id != action.request_id
            or receipt.verb != "move" or receipt.status != "unknown" or receipt.terminal or receipt.retry_allowed
            or not isinstance(port, CorticoHostedPort)):
        return None

    def lease():
        if (port.attached and port.confirmed_initial_fence and port.lease_mode == "harness"
                and port.owned_epoch == port.epoch and not port.stopping.is_set()
                and not port.control_lock.locked() and (not port.walk_request or
                    port.walk_request[1] != port.epoch and port.walk_request[2].done())):
            return port.generation(), port.task_connection
        return None

    generation = lease()
    if not generation:
        return None
    try:
        bound = fenced_launch(port, action)
        if not bound:
            return None
        async with asyncio.timeout(2):
            rid = action.request_id
            original = port.mapped(await port.rpc("result", id=rid), rid)
            if original.status != "accepted" or (original.execution_id, original.text) != bound:
                return None
            facts = await port.rpc("facts")
            if (not port._snapshot_matches(facts, "harness") or facts.get("workPending") is not False
                    or facts.get("dimension") != action.args["dimension"]):
                return None
            # Public facts alone do not validate the boot token. This read
            # requires the exact harness lease. Discard its scene payload.
            if (not port._snapshot_matches(await port.rpc("battlefield"), "harness")
                    or lease() != generation or fenced_launch(port, action) != bound):
                return None
    except (ValueError, KeyError, TypeError, RuntimeError, OSError, sqlite3.Error):
        return None
    return dict(state="released", reason="confirmed_stop", requestId=rid,
                target=dict(action.args), effects="unknown")
