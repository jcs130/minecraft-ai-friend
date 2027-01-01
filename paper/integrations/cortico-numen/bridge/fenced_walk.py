"""Keep a confirmed actuator stop separate from proof of reaching a destination."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import sqlite3
import time

from agent_mc_harness.body.hosted_mcp import HostedMcpPort
from agent_mc_harness.body.native_tasks import HOSTED_STOP, background_task
from minecraft_skills import DIRECT_WALK, bounded_goto_code, hosted_walk_pending, validate_column


class UnresolvedColumns:
    """Keep a restart from turning an unconfirmed column into a new-ID retry."""
    def __init__(self, journal, body):
        self.journal, self.body = journal, body
        self._stops = {}
        # Terminal notifications can arrive after the original query budget.
        # Retain a bounded hint for the same controller; it is not a receipt.
        self._settled = {}
        # Eligibility for a single lookup after a new, independently confirmed
        # halt. This alone never releases anything, even on the current lease.
        self._seen = set()
        self._reads = {}
        self._stop_check = None
        self._inspection = None
        self.pending = {rid for rid, in journal.db.execute(
            "SELECT id FROM dispatch WHERE body=? AND json_extract(action,'$.name')=? "
            "AND json_extract(action,'$.args.column')=1 "
            "AND (json_extract(receipt,'$.terminal') IS NOT 1 OR json_extract(receipt,'$.status')='unknown')",
            (body, DIRECT_WALK))}

    def outstanding(self):
        for rid in sorted(self.pending):
            receipt = self.journal.receipt(self.body, rid)
            if receipt and receipt.terminal and receipt.status != "unknown":
                self.pending.discard(rid)
                self._stops.pop(rid, None)
                self._reads.pop(rid, None)
                self._seen.discard(rid)
                continue
            yield rid

    def restore(self):
        """Only identity and target, never transfer an earlier seat's occupancy decision."""
        self._stops.clear()
        self._settled.clear()
        self._reads.clear()
        self._seen.clear()
        self._stop_check = None
        self._inspection = None
        rows = []
        for rid in self.outstanding():
            original = self.journal.action(self.body, rid)
            if (not original or original.request_id != rid or original.verb != "move"
                    or original.name != DIRECT_WALK):
                continue
            validate_column(original.args)
            rows.append(dict(requestId=rid, target=original.args))
            if len(rows) >= 64:
                break  # the bridge still enforces the entire set
        return rows

    def conflict(self, target, *, margin=0):
        validate_column(target)
        if type(margin) is not int or not 0 <= margin <= 4:
            raise ValueError("invalid arrival footprint")
        for rid in self.outstanding():
            original = self.journal.action(self.body, rid)
            if not original or original.request_id != rid or original.verb != "move" or original.name != DIRECT_WALK:
                return rid
            validate_column(original.args)
            # Changing the level must not turn a replay into independent work.
            if max(abs(target[k] - original.args[k]) for k in ("x", "z")) <= 4 + margin:
                return rid
        return None

    async def reconcile_delayed(self, body, current):
        """Mirror a finished, local column walk to its original pending row.

        The inline wait may end before there is even a native task number.
        Bind the exact program and live task window. Never query remote tasks
        from this path, release unknown walks, or infer a three-dimensional goal.
        """
        port = body.port
        generation = lease(port)
        if (not generation or not current() or port.body != self.body or port.ledger.body != self.body
                or not port.task_connection or port.action_journal is not self.journal):
            return
        for rid in tuple(self.outstanding()):
            original = self.journal.receipt(self.body, rid)
            if (not original or original.status != "accepted" or original.request_id != rid
                    or original.verb != "move" or original.retry_allowed or original.execution_id is not None):
                continue
            action = self.journal.action(self.body, rid)
            if (not action or action.request_id != rid or action.name != DIRECT_WALK
                    or action.args.get("column") is not True or not hosted_walk_pending(action, original)
                    or original.data != {"reason": "walk_in_progress", "originalRequestId": rid,
                                         "targetReached": False, "nextSafeRead": "result"}):
                continue
            cached = port.ledger.get(rid, port.task_connection)
            if not cached or cached["status"] not in ("completed", "failed", "rejected", "cancelled"):
                continue
            code = bounded_goto_code(action.args, direct=True)
            signature = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
            if cached["data"] != {"fingerprint": signature, "connection": port.task_connection}:
                continue
            # HostedMcpPort.result returns a terminal ledger row *before* any RPC.
            raw = await port.result(rid)
            if (raw.status != cached["status"] or raw.text != cached["text"]
                    or raw.data != cached["data"] or raw.execution_id != cached["execution_id"]):
                return
            # A direct move is projected exactly as in SkillsBody._do_act.
            # Late task numbers are absent from the original local placeholder.
            final = body.receipt(rid, "move", raw.status, raw.text[:4000],
                                 data=raw.data, execution_id=raw.execution_id)
            if (body.port is not port or not current() or generation != lease(port)
                    or self.journal.receipt(self.body, rid) != original or self.journal.action(self.body, rid) != action
                    or self.journal is not port.action_journal or port.ledger.get(rid, port.task_connection) != cached
                    or final.request_id != rid or final.verb != "move" or final.status != cached["status"]
                    or not final.terminal or final.retry_allowed or final.execution_id != cached["execution_id"]
                    or final.text != cached["text"][:4000] or final.data != cached["data"]):
                return
            self.journal.settle(self.body, final)
            self._settled[rid] = generation
            if len(self._settled) > 16:
                del self._settled[next(iter(self._settled))]
            return  # bounded to one new result per normal idle check

    def finished_hints(self, port):
        generation = lease(port)
        return [rid for rid, fence in self._settled.items() if generation and fence == generation]

    async def check_result(self, port, action, receipt):
        """Only the original result path can certify a stop. Do not cache native idle."""
        rid = action.request_id
        if rid not in self.pending:
            return None
        # The old launch, its two explicit stops and the current native queue
        # are different facts. A busy body or a timeout of the *idle* probe
        # does not invalidate a verified launch, but still forbids dispatch.
        marker = self._reads[rid] = object()
        generation = lease(port)
        if not generation:
            # No result read was attempted. Any later use will require the
            # same lease again, plus fresh checks of both journals and queue.
            return None
        self._stops.pop(rid, None)
        if (port.body != self.body or port.action_journal is not self.journal
                or receipt != self.journal.receipt(self.body, rid)):
            return None
        bound = await _original_launch(port, action, receipt, generation)
        if (not bound or marker is not self._reads.get(rid) or rid not in self.pending
                or generation != lease(port) or receipt != self.journal.receipt(self.body, rid)):
            return None
        self._seen.add(rid)
        exact = self._stops[rid] = (generation, action, receipt, bound)
        proof = await _released(port, action, generation, bound)
        if (proof and marker is self._reads.get(rid) and self._stops.get(rid) is exact
                and generation == lease(port) and receipt == self.journal.receipt(self.body, rid)):
            return proof
        return None

    async def recheck_after_stop(self, port):
        """One original read per confirmed halt and lease. Never send another move."""
        pending = tuple(self.outstanding())
        generation = lease(port)
        if (not generation or len(pending) != 1 or port.body != self.body
                or port.action_journal is not self.journal):
            return None
        rid, = pending
        known = self._stops.get(rid)
        # A restart must still obtain its first proof via the explicit original
        # result path. Only recheck a prior proof invalidated by a later halt.
        if rid not in self._seen or (known and known[0] == generation):
            return None
        head = self.journal.db.execute("SELECT id FROM dispatch WHERE body=? ORDER BY rowid DESC LIMIT 1",
                                       (self.body,)).fetchone()
        if not head or not confirmed_stop(port, head[0]):
            return None
        key = (generation, head[0], rid)
        if key == self._stop_check:
            return None
        self._stop_check = key
        action = self.journal.action(self.body, rid)
        receipt = self.journal.receipt(self.body, rid)
        if (not action or not receipt or action.request_id != rid
                or not await self.check_result(port, action, receipt)):
            return None
        if (generation != lease(port) or not confirmed_stop(port, head[0])
                or pending != tuple(self.outstanding())
                or self.journal.receipt(self.body, rid) != receipt):
            self._stops.pop(rid, None)
            return None
        return rid

    async def inspection_idle(self, port):
        """One original-result lookup for a first read racing the reconnect monitor.

        The separate proof never releases a walk or marks the actor idle for
        another operation. Cache even a failed lookup until the lease changes.
        """
        generation = lease(port)
        pending = tuple(self.outstanding())
        if not generation or port.body != self.body:
            return None
        if len(pending) != 1 or pending[0] in self._stops:
            return await self.idle(port)
        rid, = pending
        key = (generation, rid)
        if not self._inspection or self._inspection[0] != key:
            shadow = UnresolvedColumns(self.journal, self.body)
            self._inspection = (key, shadow)
            action = self.journal.action(self.body, rid)
            receipt = self.journal.receipt(self.body, rid)
            if (not action or not receipt or action.request_id != rid
                    or tuple(shadow.outstanding()) != pending
                    or not await shadow.check_result(port, action, receipt)):
                return None
        if not self._inspection or self._inspection[0] != key:
            return None
        _, shadow = self._inspection
        if tuple(shadow.outstanding()) != pending:
            return None
        facts = await shadow.idle(port)
        if (generation == lease(port) and pending == tuple(self.outstanding())
                and self._inspection == (key, shadow)):
            return facts

    def checked(self, rid, port):
        # May only explain a refusal. Never sufficient to grant a new action.
        item = self._stops.get(rid)
        return bool(item and item[0] == lease(port) and item[2] == self.journal.receipt(self.body, rid)
                    and fenced_launch(port, item[1]) == item[3])

    async def idle(self, port):
        """Revalidate the lease, world and native queue without polling old task results."""
        generation = lease(port)
        if not generation or port.body != self.body:
            return None
        pending = tuple(self.outstanding())
        def certified(rid):
            known = self._stops.get(rid)
            return (known and known[0] == generation and self.journal.receipt(self.body, rid) == known[2]
                    and fenced_launch(port, known[1]) == known[3])
        if not all(certified(rid) for rid in pending):
            return None
        worlds = {self._stops[rid][1].args["dimension"] for rid in pending}
        facts = await native_idle(port, generation, stopped_worlds=worlds)
        if (not facts or generation != lease(port) or pending != tuple(self.outstanding())
                or any(not certified(rid) for rid in pending)):
            return None
        return facts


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


def confirmed_stop(port, rid):
    if port.ledger.body != port.body:
        return None
    row = port.ledger.db.execute(
        "SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed "
        "FROM calls c JOIN hosted_stops s ON s.id=c.id WHERE c.id=? AND c.body=? AND c.fingerprint=?",
        (rid, port.body, HOSTED_STOP)).fetchone()
    return _stop(port, row)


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
    expected = {"fingerprint": signature, "connection": connection}
    # A pre-upgrade restore_request() could persist its exact placeholder
    # over the upper receipt. The original dispatch still has its body, ID
    # and arguments. Recompute the signature and verify the independent
    # native ledger. Never manufacture or write back a missing fingerprint.
    restored = (receipt.data is None and receipt.execution_id is None and receipt.retry_after_ms is None
                and receipt.text == "restored_dispatch_query_original_receipt")
    if ((receipt.data != expected and not restored)
            or port.ledger.get(rid, connection) != dict(status="accepted", text=launch,
                                                       execution_id=task, data=expected)):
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


def lease(port):
    if (not isinstance(port, CorticoHostedPort) or not port.attached or not port.confirmed_initial_fence
            or port.lease_mode != "harness" or port.owned_epoch != port.epoch or port.stopping.is_set()
            or port.control_lock.locked()):
        return None
    # walk_request retains the last dispatch task even after a successful
    # walk. A finished coroutine alone is not a native terminal receipt.
    if port.walk_request:
        rid, epoch, task = port.walk_request
        if not task.done():
            return None
        if epoch == port.epoch:
            saved = port.ledger.get(rid, port.task_connection)
            if not saved or saved["status"] not in {"completed", "failed", "rejected", "cancelled", "blocked_by_safety"}:
                return None
    return port.generation(), port.task_connection


async def native_idle(port, generation, *, stopped_worlds=()):
    """Use the original sample time. In hosted_body v1 dimension is the actual level key."""
    if not generation or lease(port) != generation:
        return None
    try:
        async with asyncio.timeout(.85):
            facts = await port.rpc("facts")
            if (not isinstance(facts, dict) or not port._snapshot_matches(facts, "harness")
                    or facts.get("workPending") is not False):
                return None
            world, sampled = facts.get("dimension"), facts.get("sampledAt")
            if (not isinstance(world, str) or not re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", world)
                    or facts.get("worldKey", world) != world or type(sampled) is not int
                    or not 0 <= time.time_ns() // 1_000_000 - sampled <= 10_000):
                return None
            # Public facts alone cannot confirm the boot token. This read requires
            # the exact harness lease. Never infer idleness from a quiet scene.
            scene = await port.rpc("battlefield")
            if (not isinstance(scene, dict) or not port._snapshot_matches(scene, "harness")
                    or scene.get("dimension", world) != world or scene.get("worldKey", world) != world
                    or generation != lease(port) or not 0 <= time.time_ns() // 1_000_000 - sampled <= 10_000):
                return None
            # A dungeon transfer can leave an unresolved walk in another level.
            # The protected battlefield call verifies this boot even when the
            # scene itself is null. Missing or contradictory data cannot attest
            # a level change. Never infer a movement result from occupancy.
            battle = scene.get("battlefield")
            if battle is not None and (not isinstance(battle, dict)
                    or battle.get("dimension", world) != world or battle.get("worldKey", world) != world):
                return None
            if any(previous != world for previous in stopped_worlds):
                if (facts.get("protocol") != "qiandengji-hosted-body/v1"
                        or scene.get("protocol") != facts["protocol"] or "battlefield" not in scene
                        or scene.get("workPending", False) is not False):
                    return None
                if battle is None:
                    # v1 explicitly emits null e.g. when there are no threats.
                    # It says nothing about idleness. Bracket the lease check
                    # with two independent, ordered native queue/level reads.
                    follow = await port.rpc("facts")
                    now = time.time_ns() // 1_000_000
                    if (not isinstance(follow, dict) or generation != lease(port)
                            or not port._snapshot_matches(follow, "harness")
                            or follow.get("protocol") != facts["protocol"]
                            or follow.get("dimension") != world or follow.get("worldKey", world) != world
                            or follow.get("workPending") is not False
                            or type(follow.get("sampledAt")) is not int
                            or not sampled < follow["sampledAt"] <= now <= sampled + 10_000
                            or not all(type(row.get("health")) in (int, float)
                                       and 0 < row["health"] < float("inf") for row in (facts, follow))):
                        return None
                elif (battle.get("dimension") != world
                        or type(battle.get("sampledAt")) is not int
                        or not sampled <= battle["sampledAt"] <= time.time_ns() // 1_000_000):
                    return None
            return dict(worldKey=world, sampledAtMs=sampled, bodyReady=True)
    except (ValueError, KeyError, TypeError, RuntimeError, OSError):
        return None


async def _original_launch(port, action, receipt, generation):
    """Match the exact historical command in both journals and at its native result endpoint."""
    if (action.name != DIRECT_WALK or not action.args.get("column") or receipt.request_id != action.request_id
            or receipt.verb != "move" or receipt.status != "unknown" or receipt.terminal or receipt.retry_allowed
            or not isinstance(port, CorticoHostedPort)):
        return None

    if not generation or generation != lease(port):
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
            if generation == lease(port) and fenced_launch(port, action) == bound:
                return bound
    except (ValueError, KeyError, TypeError, RuntimeError, OSError, sqlite3.Error):
        return None


async def _released(port, action, generation, bound):
    rid = action.request_id
    facts = await native_idle(port, generation, stopped_worlds=(action.args["dimension"],))
    if not facts or generation != lease(port) or fenced_launch(port, action) != bound:
        return None
    proof = dict(state="released", reason="confirmed_stop", requestId=rid,
                 target=dict(action.args), effects="unknown")
    if facts["worldKey"] != action.args["dimension"]:
        proof["currentWorldKey"] = facts["worldKey"]
    return proof


async def walk_occupancy(port, action, receipt):
    """Optional live result annotation, never a journal update or license to retry."""
    generation = lease(port)
    bound = await _original_launch(port, action, receipt, generation)
    if bound:
        return await _released(port, action, generation, bound)
