"""Local hosted_body protocol, real stop transitions and both temporary SQLite ledgers."""
import asyncio
import io
import json
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from test_dialogue_evidence import BODY, OWNER, NOW, HostedSession
import hosted
from fenced_walk import UnresolvedColumns, fenced_launch, walk_occupancy
from minecraft_skills import DIRECT_WALK, bounded_goto_code

WORLD = "minecraft:aincrad"
RID = "original_walk_01"
TARGET = dict(x=12, z=23, column=True, dimension=WORLD)
LAUNCH = ("The script stopped at line 1 (numen_hosted.move.walk_only) after 2 calls: "
          "an urgent target appeared; t154 keeps running.")


def finish(at=NOW + 1, task="t154", tool="numen_hosted.move.walk_only"):
    return dict(type="task_finished", id="finish1", at=at,
                text=f'<event kind="task_finished" id="{task}" task="{tool}" status="stopped">not reached</event>')


class Session(HostedSession):
    def __init__(self):
        super().__init__()
        self.ops = []
        self.extra_facts = {}
        self.launch = LAUNCH
        self.sibling = None
        self.after_read = None
        self.observe_extra = {}
        self.battlefield = None

    async def call_tool(self, tool, args):
        op = args["op"]
        self.ops.append((op, args.get("id")))
        if op in ("call", "result"):
            if args["id"] == "sibling_survey":
                if self.sibling:
                    await self.sibling()
                raise RuntimeError("sibling unavailable")
            assert args["id"] == RID
            value = dict(id=RID, state="blocked", message=json.dumps(dict(success=False, message=self.launch)))
            return SimpleNamespace(isError=False, structuredContent=value)
        # battlefield is a read that verifies the exact harness boot and epoch.
        reply = await super().call_tool(tool, dict(args, op="heartbeat") if op == "battlefield" else args)
        if op == "facts":
            reply.structuredContent.update(dict(workPending=False, sampledAt=time.time_ns() // 1_000_000) | self.extra_facts)
        if op == "observe":
            reply.structuredContent.update(self.observe_extra)
        if op == "battlefield":
            if self.battlefield is not None:
                reply.structuredContent.update(self.battlefield)
            if self.after_read:
                self.after_read()
        return reply


class FencedWalk(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.file = Path(temp.name) / "role.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=temp.name)))
        self.cfg, self.journal, self.body = hosted.load_body(self.file)
        self.addCleanup(self.journal.close)
        self.session = Session()
        self.port = self.body.port
        self.port.session = self.session
        self.addAsyncCleanup(self.close)
        await self.port.open()
        self.walk = hosted.BodyAction(verb="move", name=DIRECT_WALK, args=TARGET, request_id=RID)
        await self.stop("pause_before")
        self.journal.begin(BODY, self.walk)
        self.window = self.port.task_connection
        result = await self.port.start_walk(bounded_goto_code(TARGET, direct=True), RID)
        self.assertEqual((result.status, result.execution_id), ("accepted", "t154"))
        saved = self.port.ledger.get(RID, self.window)
        self.unknown = self.body.receipt(RID, "move", "unknown", data=saved["data"])
        self.journal.settle(BODY, self.unknown)

    async def close(self):
        if not self.port.closing:
            await self.port.close()

    async def stop(self, rid):
        self.journal.begin(BODY, hosted.BodyAction(verb="stop", request_id=rid))
        result = await self.port.halt(rid)
        self.assertEqual(result.status, "completed")
        self.journal.settle(BODY, self.body.receipt(rid, "stop", result.status, data=result.data))

    async def proof(self):
        return await walk_occupancy(self.port, self.walk, self.unknown)

    def admit_column(self):
        receipt = self.body.receipt(RID, "move", "accepted",
            data=dict(reason="walk_in_progress", originalRequestId=RID, targetReached=False, nextSafeRead="result"))
        with self.journal.db:
            self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (receipt.model_dump_json(), RID))
        return receipt

    async def test_late_column_finish_settles_from_same_local_ledger_once(self):
        original = self.admit_column()
        cols = UnresolvedColumns(self.journal, BODY)
        before = self.session.ops[:]
        self.assertEqual(cols.restore(), [dict(requestId=RID, target=TARGET)])
        await cols.reconcile_delayed(self.body, lambda: True)
        self.assertEqual(self.journal.receipt(BODY, RID), original)
        self.assertEqual(cols.finished_hints(self.port), [])
        self.port.ledger.save(RID, "completed", "arrived within 2 blocks", "t154")
        saved = self.port.ledger.get(RID, self.window)
        await cols.reconcile_delayed(self.body, lambda: True)
        final = self.journal.receipt(BODY, RID)
        self.assertEqual((final.verb, final.status, final.execution_id), ("move", "completed", "t154"))
        self.assertNotIn("targetReached", final.data)
        self.assertEqual(cols.finished_hints(self.port), [RID])
        await cols.reconcile_delayed(self.body, lambda: True)
        self.assertEqual(list(cols.outstanding()), [])
        self.assertEqual(self.session.ops, before)
        self.assertEqual(self.port.ledger.get(RID, self.window), saved)
        self.assertEqual(cols.restore(), [])
        self.assertEqual(cols.finished_hints(self.port), [])

    async def test_malformed_placeholder_does_not_consume_a_finished_walk(self):
        original = self.admit_column()
        self.port.ledger.save(RID, "completed", "arrived within 2 blocks", "t104")
        cols = UnresolvedColumns(self.journal, BODY)
        cols.restore()
        before = self.session.ops[:]
        for change in ({"originalRequestId":"unrelated_move"}, {"nextSafeRead":"move"},
                       {"targetReached":True}, {"unrelated":"sibling_step"}):
            bad = original.model_copy(update={"data": {**original.data, **change}})
            with self.journal.db:
                self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (bad.model_dump_json(), RID))
            await cols.reconcile_delayed(self.body, lambda: True)
            self.assertEqual(self.journal.receipt(BODY, RID), bad)
            self.assertEqual(cols.finished_hints(self.port), [])
        self.assertEqual(self.session.ops, before)

    async def test_late_inline_finish_without_task_id(self):
        self.admit_column()
        cols = UnresolvedColumns(self.journal, BODY)
        with self.port.ledger.db:
            self.port.ledger.db.execute("UPDATE calls SET task=NULL,status='completed',text='at radius' WHERE id=?", (RID,))
        before = self.session.ops[:]
        await cols.reconcile_delayed(self.body, lambda: True)
        self.assertEqual(self.journal.receipt(BODY, RID).status, "completed")
        self.assertIsNone(self.journal.receipt(BODY, RID).execution_id)
        self.assertEqual(self.session.ops, before)

    async def test_delayed_walk_requires_scope_current_generation_and_both_records(self):
        original = self.admit_column()
        cols = UnresolvedColumns(self.journal, BODY)
        self.port.ledger.save(RID, "failed", "cannot reach", "t154")
        before = self.session.ops[:]
        for db, sql in (
            (self.port.ledger.db, "UPDATE calls SET epoch='elsewhere' WHERE id=?"),
            (self.port.ledger.db, "UPDATE calls SET fingerprint='other' WHERE id=?"),
            (self.port.ledger.db, "UPDATE calls SET status='unknown' WHERE id=?"),
            (self.journal.db, "UPDATE dispatch SET action=json_set(action,'$.args.x',9) WHERE id=?"),
            (self.journal.db, "UPDATE dispatch SET action=json_set(action,'$.args.dimension','minecraft:overworld') WHERE id=?"),
            (self.journal.db, "UPDATE dispatch SET receipt=json_set(receipt,'$.data.originalRequestId','other') WHERE id=?"),
            (self.journal.db, "UPDATE dispatch SET receipt=json_set(receipt,'$.status','unknown') WHERE id=?")):
            with self.subTest(sql=sql):
                db.execute(sql, (RID,))
                await cols.reconcile_delayed(self.body, lambda: True)
                self.assertEqual(cols.finished_hints(self.port), [])
                db.rollback()
        allowed = iter([True, False])
        await cols.reconcile_delayed(self.body, lambda: next(allowed))
        self.assertEqual(self.journal.receipt(BODY, RID), original)
        await cols.reconcile_delayed(self.body, lambda: True)
        self.assertEqual(self.journal.receipt(BODY, RID).status, "failed")
        self.assertEqual(self.session.ops, before)

    async def test_pause_collects_finish_despite_failing_sibling(self):
        self.port.ledger.begin("sibling_survey", "other", self.window)
        self.session.rows.append(finish())
        await self.stop("pause_after")
        result = await self.port.result(RID)
        self.assertEqual((result.status, result.execution_id), ("failed", "t154"))
        self.assertEqual(self.port.ledger.get("sibling_survey", self.window)["status"], "unknown")
        self.assertIsNone(await self.proof())
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_late_finish_after_sibling_timeout(self):
        async def stalled():
            self.session.rows.append(finish())
            await asyncio.sleep(10)
        self.session.sibling = stalled
        self.port.ledger.begin("sibling_survey", "other", self.window)
        await self.stop("pause_after")
        self.assertEqual((await self.port.result(RID)).status, "failed")
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_stale_or_unrelated_finish_never_settles_the_walk(self):
        self.session.rows.extend([finish(at=NOW), finish(task="t155"), finish(tool="numen_hosted.scan.block")])
        await self.stop("pause_after")
        self.assertEqual((await self.port.result(RID)).status, "unknown")
        self.assertEqual(self.port.ledger.get(RID, self.window)["status"], "accepted")

    async def test_mismatched_observer_rejects_current_finish(self):
        self.session.rows.append(finish())
        self.session.observe_extra["serverId"] = "not-test"
        await self.stop("pause_after")
        self.assertEqual((await self.port.result(RID)).status, "unknown")

    async def test_only_release_occupancy_when_original_and_current_lease_both_match(self):
        self.assertIsNone(await self.proof())
        await self.stop("pause_after")
        expected = dict(state="released", reason="confirmed_stop", requestId=RID, target=TARGET, effects="unknown")
        self.assertEqual(await self.proof(), expected)
        self.assertEqual(self.session.ops[-3:], [("result", RID), ("facts", None), ("battlefield", None)])
        for facts in (dict(workPending=True), dict(workPending=None), dict(epoch=500), dict(mode="paused"),
                      dict(roleUuid=OWNER), dict(serverId="another"), dict(dimension="minecraft:the_end"),
                      dict(fenced=False), dict(ready=False)):
            self.session.extra_facts = facts
            self.assertIsNone(await self.proof(), facts)
        self.session.extra_facts = {}
        self.session.launch = LAUNCH.replace("t154", "t155")
        self.assertIsNone(await self.proof())
        self.session.launch = LAUNCH
        self.session.after_read = lambda: setattr(self.port, "lost", True)
        self.assertIsNone(await self.proof())
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_legacy_restore_requires_the_original_native_launch_and_exact_placeholder(self):
        placeholder = self.body.receipt(RID, "move", "unknown", "restored_dispatch_query_original_receipt")
        self.journal.settle(BODY, placeholder)
        columns = UnresolvedColumns(self.journal, BODY)
        self.assertIsNone(await columns.check_result(self.port, self.walk, placeholder))
        await self.stop("pause_after")
        before = self.journal.db.total_changes
        proof = await columns.check_result(self.port, self.walk, placeholder)
        self.assertEqual(proof, dict(state="released", reason="confirmed_stop", requestId=RID,
                                     target=TARGET, effects="unknown"))
        self.assertEqual(columns.conflict(TARGET), RID)
        self.assertEqual(self.journal.db.total_changes, before)
        self.assertEqual(self.journal.receipt(BODY, RID), placeholder)
        self.session.launch = LAUNCH.replace("t154", "t155")
        self.assertIsNone(await columns.check_result(self.port, self.walk, placeholder))
        self.session.launch = LAUNCH
        db = self.port.ledger.db
        db.execute("UPDATE calls SET fingerprint='unrelated' WHERE id=?", (RID,))
        try:
            self.assertIsNone(await columns.check_result(self.port, self.walk, placeholder))
        finally:
            db.rollback()
        for change in (dict(text="unknown"), dict(execution_id="t154"), dict(retry_after_ms=1),
                       dict(data={}), dict(data={"connection": self.window, "fingerprint": "other"})):
            bad = placeholder.model_copy(update=change)
            self.journal.settle(BODY, bad)
            self.assertIsNone(await columns.check_result(self.port, self.walk, bad))
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    def change_level(self, world):
        # The actual v1 battlefield has its own nested level and time.
        now = time.time_ns() // 1_000_000
        self.session.extra_facts = {"dimension": world, "sampledAt": now}
        self.session.battlefield = {"battlefield": {"dimension": world, "sampledAt": now, "selfId": 811}}

    async def test_level_change_keeps_original_unknown_but_releases_only_the_actuator(self):
        await self.stop("pause_after")
        columns = UnresolvedColumns(self.journal, BODY)
        self.assertEqual((await columns.check_result(self.port, self.walk, self.unknown))["target"], TARGET)
        before = self.journal.db.total_changes
        reads = self.session.ops.count(("result", RID))
        new = "minecraft:overworld"
        self.change_level(new)
        # No polling the original task after a normal dungeon transfer.
        self.assertEqual((await columns.idle(self.port))["worldKey"], new)
        self.assertEqual(self.session.ops.count(("result", RID)), reads)
        self.assertEqual(columns.conflict(dict(TARGET, dimension=new)), RID)
        self.assertEqual(columns.conflict(dict(TARGET, x=16, z=27, dimension=new)), RID)
        self.assertIsNone(columns.conflict(dict(TARGET, x=17, dimension=new)))
        # A fresh seat after a restart still needs an original-ID lookup.
        columns = UnresolvedColumns(self.journal, BODY)
        self.assertIsNone(await columns.idle(self.port))
        proof = await columns.check_result(self.port, self.walk, self.unknown)
        self.assertEqual(proof, dict(state="released", reason="confirmed_stop", requestId=RID,
                                     target=TARGET, currentWorldKey=new, effects="unknown"))
        self.assertEqual((await columns.idle(self.port))["worldKey"], new)
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)
        self.assertEqual(self.journal.db.total_changes, before)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_changed_level_requires_fresh_matching_facts_and_nested_lease_read(self):
        await self.stop("pause_after")
        new = "minecraft:overworld"
        self.change_level(new)
        now = self.session.extra_facts["sampledAt"]
        ok = dict(self.session.battlefield["battlefield"])
        for patch in (None, {}, dict(ok, dimension=WORLD), dict(ok, worldKey=WORLD),
                      dict(ok, sampledAt=now-1), dict(ok, sampledAt=now+30000), dict(ok, sampledAt=True)):
            self.session.battlefield = {"battlefield": patch}
            self.assertIsNone(await self.proof(), patch)
        for invalid in (dict(epoch=self.port.epoch+1), dict(fenced=False), dict(roleUuid=OWNER),
                        dict(serverId="wrong"), dict(ready=False), dict(mode="paused"),
                        dict(dimension=WORLD), dict(protocol="unknown")):
            self.session.battlefield = {"battlefield": ok, **invalid}
            self.assertIsNone(await self.proof(), invalid)
        self.session.battlefield = {"battlefield": ok}
        self.session.extra_facts["workPending"] = True
        self.assertIsNone(await self.proof())
        self.session.extra_facts["workPending"] = False
        self.session.after_read = lambda: setattr(self.port, "lost", True)
        self.assertIsNone(await self.proof())
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_no_inference_from_mixed_windows_missing_stops_or_shifted_target(self):
        await self.stop("pause_after")
        self.assertTrue(fenced_launch(self.port, self.walk))
        for db, sql in (
            (self.port.ledger.db, "UPDATE hosted_stops SET pause_confirmed=0 WHERE id='pause_after'"),
            (self.port.ledger.db, "UPDATE hosted_stops SET boot='other' WHERE id='pause_before'"),
            (self.port.ledger.db, "UPDATE calls SET fingerprint='mismatch' WHERE id='original_walk_01'"),
            (self.port.ledger.db, "INSERT INTO calls SELECT 'duplicate',body,fingerprint,epoch,task,status,text "
                                  "FROM calls WHERE id='original_walk_01'"),
            (self.journal.db, "UPDATE dispatch SET receipt=NULL WHERE id='pause_after'"),
            (self.journal.db, "UPDATE dispatch SET body='other' WHERE id='original_walk_01'"),
            (self.journal.db, "UPDATE dispatch SET action=json_set(action,'$.args.x',13) WHERE id='original_walk_01'"),
        ):
            with self.subTest(sql=sql):
                db.execute(sql)
                try:
                    self.assertIsNone(await self.proof())
                finally:
                    db.rollback()

    async def test_reopened_ledger_preserves_same_target_guard_despite_confirmed_stop(self):
        await self.stop("pause_after")
        reopened = hosted.ActionJournal(Path(self.file).parent / "cortico-actions.sqlite3")
        try:
            columns = UnresolvedColumns(reopened, BODY)
            self.assertEqual(columns.conflict(TARGET), RID)
            self.assertEqual(columns.conflict(dict(TARGET, x=16, z=19)), RID)
            self.assertIsNone(columns.conflict(dict(TARGET, x=17)))
            self.assertIsNone(UnresolvedColumns(reopened, OWNER).conflict(TARGET))
            self.journal.settle(BODY, self.body.receipt(RID, "move", "failed"))
            self.assertIsNone(columns.conflict(TARGET))
        finally:
            reopened.close()

    async def test_original_id_stdio_read_does_not_overwrite_fingerprint_or_claim_success(self):
        await self.stop("pause_after")
        frames = []
        class Control:
            attached = False
            def __init__(self, *args): pass
            def state(self): return "ready"
            async def run(self, **kwargs): pass
        stream = io.StringIO(json.dumps({"id": "query", "op": "result", "request_id": RID}) + "\n")
        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", frames.append),
              patch.object(hosted.sys, "stdin", stream)):
            await hosted.serve(self.file)
        view = next(row for row in frames if row.get("id") == "query")["result"]
        self.assertEqual((view["request_id"], view["status"], view["terminal"], view["retry_allowed"]),
                         (RID, "unknown", False, False))
        self.assertEqual(view["walkOccupancy"]["target"], TARGET)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)
        journal = hosted.ActionJournal(Path(self.file).parent / "cortico-actions.sqlite3")
        try:
            self.assertEqual(journal.receipt(BODY, RID), self.unknown)
        finally:
            journal.close()

    async def test_travel_behind_a_real_stop_and_one_occupancy_read(self):
        from goal_attempts import GoalAttempts
        from tracked_travel import pending_head, server_request_id
        await self.stop("pause_after")
        columns = UnresolvedColumns(self.journal, BODY)
        self.assertIsNone(await columns.recheck_after_stop(self.port))
        self.assertTrue(await columns.check_result(self.port, self.walk, self.unknown))
        action = hosted.BodyAction(verb="command", request_id="original_trip", args={"line": "/mycli goto arena"})
        self.journal.begin(BODY, action)
        goals = GoalAttempts(self.journal, BODY)
        goals.remember("travel:arena", action.request_id)
        server_id = server_request_id(BODY, action)
        pending = dict(schemaVersion=1, requestId=server_id, status="pending", terminal=False,
                       reason="loading", target="arena", spentMana=0)
        receipt = self.body.receipt(action.request_id, "command", "accepted",
                    data=dict(kind="tracked_travel", target="arena", serverRequestId=server_id, receipt=pending))
        self.journal.settle(BODY, receipt)
        await self.stop("pause_after_trip")
        self.assertIsNone(pending_head(self.journal, BODY, goals))
        self.assertEqual(pending_head(self.journal, BODY, goals, port=self.port)[:2], (action, receipt))
        reads = self.session.ops.count(("result", RID))
        self.assertEqual(await columns.recheck_after_stop(self.port), RID)
        self.assertIsNone(await columns.recheck_after_stop(self.port))
        self.assertEqual(columns.conflict(TARGET), RID)
        self.assertEqual(self.session.ops.count(("result", RID)), reads + 1)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)
        self.assertEqual(self.journal.receipt(BODY, action.request_id), receipt)
        self.port.ledger.db.execute("UPDATE hosted_stops SET pause_confirmed=0 WHERE id='pause_after_trip'")
        self.assertIsNone(pending_head(self.journal, BODY, goals, port=self.port))
        restored = UnresolvedColumns(self.journal, BODY)
        self.assertIsNone(await restored.recheck_after_stop(self.port))

    async def test_inspection_race_does_not_release_a_walk_or_enable_other_work(self):
        await self.stop("pause_after")
        columns = UnresolvedColumns(self.journal, BODY)
        prior_reads = self.session.ops.count(("result", RID))
        baseline = self.journal.db.total_changes
        for _ in range(2):
            self.assertTrue((await columns.inspection_idle(self.port))["bodyReady"])
            self.assertIsNone(await columns.idle(self.port))
            self.assertEqual(columns.conflict(TARGET), RID)
        self.session.extra_facts["workPending"] = True
        self.assertIsNone(await columns.inspection_idle(self.port))
        self.session.extra_facts["workPending"] = False
        self.assertEqual(self.session.ops.count(("result", RID)), prior_reads + 1)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)
        self.assertEqual(self.journal.db.total_changes, baseline)
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)
        self.assertIsNotNone(await columns.check_result(self.port, self.walk, self.unknown))
        self.assertIsNotNone(await columns.idle(self.port))

    async def test_failed_inspection_never_polls_or_uses_an_old_generation(self):
        await self.stop("pause_after")
        columns = UnresolvedColumns(self.journal, BODY)
        prior_reads = self.session.ops.count(("result", RID))
        self.session.launch = LAUNCH.replace("t154", "t155")
        self.assertIsNone(await columns.inspection_idle(self.port))
        self.session.launch = LAUNCH
        self.assertIsNone(await columns.inspection_idle(self.port))
        self.assertEqual(self.session.ops.count(("result", RID)), prior_reads + 1)
        columns.restore()
        self.session.after_read = self.port.stopping.set
        self.assertIsNone(await columns.inspection_idle(self.port))
        self.port.stopping.clear()
        self.assertIsNone(await columns.idle(self.port))

    async def test_old_launch_does_not_disappear_if_second_read_overlaps_new_native_work(self):
        await self.stop("pause_after")
        cols = UnresolvedColumns(self.journal, BODY)
        self.assertTrue(await cols.check_result(self.port, self.walk, self.unknown))
        self.session.extra_facts["workPending"] = True
        self.assertIsNone(await cols.check_result(self.port, self.walk, self.unknown))
        self.assertIsNone(await cols.idle(self.port))
        reads = self.session.ops.count(("result", RID))
        self.session.extra_facts["workPending"] = False
        self.assertTrue((await cols.idle(self.port))["bodyReady"])
        self.assertEqual(self.session.ops.count(("result", RID)), reads)
        self.assertEqual(cols.conflict(TARGET), RID)
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_recheck_on_new_confirmed_halt_after_busy_read_is_once_and_only_by_original(self):
        await self.stop("pause_after")
        cols = UnresolvedColumns(self.journal, BODY)
        self.session.extra_facts["workPending"] = True
        self.assertIsNone(await cols.check_result(self.port, self.walk, self.unknown))
        self.assertIsNone(await cols.idle(self.port))
        await self.stop("pause_again")
        before = self.session.ops.count(("result", RID))
        for _ in range(3):
            self.assertIsNone(await cols.recheck_after_stop(self.port))
        self.assertEqual(self.session.ops.count(("result", RID)), before+1)
        self.session.extra_facts["workPending"] = False
        self.assertTrue((await cols.idle(self.port))["bodyReady"])
        self.assertEqual(self.session.ops.count(("result", RID)), before+1)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)
        cols.restore()
        self.assertIsNone(await cols.idle(self.port))
        self.assertIsNone(await cols.recheck_after_stop(self.port))

    async def test_bad_launch_revokes_previous_witness_even_after_idle(self):
        await self.stop("pause_after")
        cols = UnresolvedColumns(self.journal, BODY)
        self.assertTrue(await cols.check_result(self.port, self.walk, self.unknown))
        self.session.launch = LAUNCH.replace("t154", "t155")
        self.assertIsNone(await cols.check_result(self.port, self.walk, self.unknown))
        self.assertIsNone(await cols.idle(self.port))
        self.assertIsNone(await cols.recheck_after_stop(self.port))
        self.assertIsNone(await cols.idle(self.port))
        self.assertEqual(cols.conflict(TARGET), RID)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_matching_launch_never_overrides_later_fingerprint_change(self):
        await self.stop("pause_after")
        cols = UnresolvedColumns(self.journal, BODY)
        self.session.extra_facts["workPending"] = True
        self.assertIsNone(await cols.check_result(self.port, self.walk, self.unknown))
        self.session.extra_facts["workPending"] = False
        self.port.ledger.db.execute("UPDATE hosted_stops SET pause_confirmed=0 WHERE id='pause_after'")
        self.assertFalse(cols.checked(RID, self.port))
        self.assertIsNone(await cols.idle(self.port))
        self.assertEqual(cols.conflict(TARGET), RID)

    async def test_changed_lease_during_read_cannot_release_or_retain_witness(self):
        await self.stop("pause_after")
        cols = UnresolvedColumns(self.journal, BODY)
        self.session.after_read = lambda: cols.restore()
        self.assertIsNone(await cols.check_result(self.port, self.walk, self.unknown))
        self.session.after_read = None
        self.assertIsNone(await cols.idle(self.port))
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_restart_restores_identity_not_occupancy_and_never_polls_a_parked_walk(self):
        await self.stop("pause_after")
        columns = UnresolvedColumns(self.journal, BODY)
        rows = [dict(requestId=RID, target=TARGET)]
        self.assertEqual(columns.restore(), rows)
        self.assertIsNone(await columns.idle(self.port))  # latest ledger row is a successful stop
        self.assertIsNone(UnresolvedColumns(self.journal, OWNER).conflict(TARGET))
        before = self.journal.db.total_changes
        proof = await columns.check_result(self.port, self.walk, self.unknown)
        self.assertEqual(proof["state"], "released")
        reads = self.session.ops.count(("result", RID))
        for _ in range(10):
            self.assertTrue((await columns.idle(self.port))["bodyReady"])
        self.assertEqual(self.session.ops.count(("result", RID)), reads)
        self.assertEqual(columns.conflict(TARGET), RID)
        self.assertIsNone(columns.conflict(dict(TARGET, x=25)))
        self.assertEqual(self.journal.db.total_changes, before)
        self.assertEqual(columns.restore(), rows)
        self.assertIsNone(await columns.idle(self.port))
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def test_finished_dispatch_task_requires_a_real_terminal_and_must_not_deadlock_later_idle(self):
        await self.stop("pause_after")
        columns = UnresolvedColumns(self.journal, BODY)
        self.assertTrue(await columns.check_result(self.port, self.walk, self.unknown))
        self.port.ledger.begin("other_walk", "different", self.port.task_connection)
        done = asyncio.create_task(asyncio.sleep(0))
        self.port.walk_request = ("other_walk", self.port.epoch, done)
        self.assertIsNone(await columns.idle(self.port))
        await done
        self.assertIsNone(await columns.idle(self.port))
        self.port.ledger.save("other_walk", "completed", "arrived", None)
        self.assertTrue((await columns.idle(self.port))["bodyReady"])
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)

    async def test_ready_needs_a_new_native_sample_on_each_decision_even_after_stopped_result(self):
        await self.stop("pause_after")
        columns = UnresolvedColumns(self.journal, BODY)
        self.assertTrue(await columns.check_result(self.port, self.walk, self.unknown))
        now = time.time_ns() // 1_000_000
        for extra in ({"sampledAt": now-10001}, {"sampledAt": now+30000}, {"sampledAt": True},
                      {"sampledAt": None}, {"workPending": True}, {"workPending": 0},
                      {"worldKey": "minecraft:overworld"}, {"dimension": "minecraft:the_end"},
                      {"dimension": None}, {"epoch": self.port.epoch+1}, {"roleUuid": OWNER}):
            self.session.extra_facts = extra
            self.assertIsNone(await columns.idle(self.port), extra)
        self.session.extra_facts = {}
        self.session.after_read = lambda: setattr(self.port, "lost", True)
        self.assertIsNone(await columns.idle(self.port))
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)

    async def test_stdio_reconnect_without_manual_input_keeps_same_target_blocked_and_progress_separate(self):
        await self.replay(WORLD)

    async def test_stdio_cross_world_rejects_wrong_level_and_overlapping_columns(self):
        await self.replay("minecraft:overworld")

    async def test_stdio_empty_battle_between_two_idle_samples_releases_only_independent_work(self):
        legacy = self.body.receipt(RID, "move", "unknown", "restored_dispatch_query_original_receipt")
        self.journal.settle(BODY, legacy)
        self.unknown = legacy
        await self.replay("minecraft:overworld", quiet=True)

    async def test_null_battle_needs_two_consistent_live_reads(self):
        await self.stop("pause_after")
        world = "minecraft:overworld"
        now = time.time_ns() // 1_000_000
        base = dict(dimension=world, sampledAt=now-100, health=16)
        self.session.extra_facts = base
        self.session.battlefield = {}
        self.assertIsNone(await self.proof())
        self.session.battlefield = {"battlefield": None}
        # Model intervening work, death, transfer, expiry, duplicate samples,
        # loss of the seat, or a reply for another role/server.
        for mismatch in (dict(workPending=True), dict(workPending=None), dict(fenced=False),
                         dict(ready=False), dict(health=0), dict(health=None), dict(health=True),
                         dict(epoch=self.port.epoch+1), dict(roleUuid=OWNER), dict(serverId="wrong"),
                         dict(mode="paused"), dict(protocol=None), dict(sampledAt=now-100),
                         dict(sampledAt=now-101), dict(sampledAt=now+60000), dict(sampledAt=None),
                         dict(dimension=WORLD), dict(worldKey=WORLD), dict(dimension=None)):
            self.session.extra_facts = base
            second = dict(base, sampledAt=now) | mismatch
            self.session.after_read = lambda: setattr(self.session, "extra_facts", second)
            self.assertIsNone(await self.proof(), mismatch)
        self.session.extra_facts = base
        second = dict(base, sampledAt=now)
        self.assertEqual((await self.proof())["currentWorldKey"], world)
        self.assertEqual(self.session.ops[-3:], [("facts", None), ("battlefield", None), ("facts", None)])
        self.assertEqual(self.journal.receipt(BODY, RID), self.unknown)

    async def test_arrival_radius_is_added_to_the_existing_column_guard(self):
        columns = UnresolvedColumns(self.journal, BODY)
        for radius in range(1, 5):
            near = dict(TARGET, x=TARGET["x"] + 4 + radius)
            self.assertEqual(columns.conflict(near, margin=radius), RID)
            self.assertIsNone(columns.conflict(dict(near, x=near["x"] + 1), margin=radius))
        for bad in (True, -1, 5, None, 2.0):
            with self.assertRaises(ValueError):
                columns.conflict(TARGET, margin=bad)

    def test_radius_is_not_a_point_for_recovery_or_a_floor_exemption(self):
        step = dict(skill="goto", walkOnly=True, at=[31, 80, 0], radius=2)
        self.assertIsNone(hosted.single_waypoint([step]))
        self.assertEqual(hosted.single_waypoint([step], allow_radius=True), step)
        scene = dict(dimension=WORLD, block=[30, 80, 0])
        target = dict(x=31, z=0, dimension=WORLD, column=True)
        self.assertEqual(hosted.landing_conflict(target, {RID: (25, 64, 0)}, waypoint=step, scene=scene), RID)
        self.assertIsNone(hosted.landing_conflict(target, {RID: (24, 64, 0)}, waypoint=step, scene=scene))

    async def test_single_waypoint_checks_original_world_fence_and_pins_y(self):
        import queue
        await self.stop("pause_after")
        frames, seen = [], []
        current = "minecraft:overworld"
        stream = queue.Queue()

        class Control:
            attached = False
            def __init__(self, body, config, journal, active, emit):
                self.emit = emit
            def state(self): return "ready"
            async def run(self, **kwargs):
                self.emit({"control": "ready", "body": BODY})

        async def submit(skills, rid, steps, can_submit):
            seen.append((rid, steps, can_submit()))
            return {"request_id": rid, "status": "accepted"}

        def go(key, **extra):
            step = dict(skill="goto", at=[-314, 68, -2], walkOnly=True)
            return dict(op="skill_submit", request_id=key, steps=[step | extra])

        sequence = [
            go("before_lookup"), dict(op="result", request_id=RID),
            go("too_close", at=[TARGET["x"] + 4, 90, TARGET["z"]]), go("rel_step", at=["~1", 68, 3]),
            go("denied_world", dimension=WORLD), go("after_transfer"), go("while_busy"),
            go("new_independent"),
            go("two_step_overlap", at=[TARGET["x"] + 6, 68, TARGET["z"]], radius=2),
            go("too_wide", radius=5), go("flag_radius", radius=True),
            go("ordinary_radius", at=[-490, 67, -495], radius=2),
            go("allow_dig", radius=1, walkOnly=False),
            dict(op="result", request_id=RID), go("while_executing", radius=2), go("after_running", radius=2),
        ]
        busy = False

        def emit(row):
            frames.append(row)
            if row.get("control") != "ready" and "id" not in row:
                return
            index = row.get("id", -1) + 1
            self.change_level(WORLD if index == 5 else current)
            nonlocal busy
            busy = index in (13, 14)
            self.session.extra_facts["workPending"] = index == 6
            stream.put(json.dumps(dict(id=index, **sequence[index])) + "\n" if index < len(sequence) else "")

        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", emit),
              patch.object(hosted.SkillSequence, "busy", property(lambda _: busy)),
              patch.object(hosted.SkillSequence, "submit_with_read_back", submit),
              patch.object(hosted.sys, "stdin", SimpleNamespace(readline=lambda _: stream.get(timeout=3)))):
            await hosted.serve(self.file)
        data = {row["id"]: row["result"] for row in frames if "id" in row}
        self.assertEqual(data[1]["walkOccupancy"]["currentWorldKey"], current)
        for i in (0, 2, 3, 4, 5, 6, 8, 9, 10, 12):
            self.assertEqual(data[i]["original_request_id"], RID)
            self.assertTrue(data[i]["dispatch_skipped"])
        self.assertEqual(data[13]["status"], "unknown")
        self.assertNotIn("walkOccupancy", data[13])
        self.assertIn("另一项操作", data[13]["nextCheck"])
        self.assertEqual(data[14]["reason"], "skill_sequence_active_use_numen_queue")
        self.assertEqual(seen, [
            ("new_independent", [dict(skill="goto", walkOnly=True,
                                     at=[-314, 68, -2], dimension=current)], True),
            ("ordinary_radius", [dict(skill="goto", walkOnly=True, radius=2,
                                     at=[-490, 67, -495], dimension=current)], True),
            ("after_running", [dict(skill="goto", walkOnly=True, radius=2,
                                   at=[-314, 68, -2], dimension=current)], True),
        ])
        journal = hosted.ActionJournal(self.file.parent / "cortico-actions.sqlite3")
        try:
            self.assertEqual(journal.receipt(BODY, RID), self.unknown)
        finally:
            journal.close()
        self.assertEqual(self.session.ops.count(("call", RID)), 1)

    async def replay(self, current, quiet=False):
        # Timed host probes read only the original receipt. Replay two model
        # proposals through the real dispatch gate with an isolated actuator.
        await self.stop("pause_after")
        # The original stop already attempted a read in its own task window.
        before_attach = self.session.ops.count(("result", RID))
        frames = []
        class Control:
            attached = False
            def __init__(self, body, config, journal, dispatching, emit):
                self.emit = emit
            def state(self): return "ready"
            async def run(self, **kwargs):
                self.emit({"control": "ready", "body": BODY})
        history = []
        async def act(action):
            history.append(action.request_id)
            return self.body.receipt(action.request_id, action.verb, "completed")
        import queue
        stream = queue.Queue()
        def move(rid, dx, dimension=current):
            return dict(op="act", request_id=rid, verb="move",
                        args=dict(TARGET, x=TARGET["x"]+dx, dimension=dimension))
        sequence = [
            move("early_attempt", 20), dict(op="recovery_check"),
            dict(op="result", request_id=RID), dict(op="recovery_check"),
            move("repeat_walk", 0), move("overlapping_walk", 4),
            dict(op="skill_submit", request_id="nested_walk", steps=[dict(skill="goto", at=[12,64,23])]),
            move("busy_attempt", 20), move("wrong_level", 20, "minecraft:the_end"),
            move("independent_walk", 20),
        ]
        def emit(row):
            frames.append(row)
            if row.get("control") != "ready" and "id" not in row:
                return
            index = row.get("id", -1) + 1
            self.change_level(current)
            if quiet:
                self.session.battlefield = {"battlefield": None}
                self.session.extra_facts.update(sampledAt=time.time_ns() // 1_000_000 - 10, health=14)
                self.session.after_read = lambda: self.session.extra_facts.update(
                    sampledAt=time.time_ns() // 1_000_000)
            self.session.extra_facts["workPending"] = index == 7
            stream.put(json.dumps(dict(id=index, **sequence[index])) + "\n" if index < len(sequence) else "")
        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", emit),
              patch.object(self.body, "act", act),
              patch.object(hosted.sys, "stdin", SimpleNamespace(readline=lambda _: stream.get(timeout=3)))):
            await hosted.serve(self.file)
        self.assertEqual(next(row["pendingColumns"] for row in frames if "control" in row),
                         [dict(requestId=RID, target=TARGET)])
        data = {row["id"]:row["result"] for row in frames if "id" in row}
        self.assertFalse(data[1]["idle"])
        self.assertEqual((data[2]["status"], data[2]["walkOccupancy"]["effects"]), ("unknown", "unknown"))
        self.assertTrue(data[3]["idleWork"]["bodyReady"])
        self.assertEqual(data[2]["walkOccupancy"]["target"], TARGET)
        self.assertEqual(data[3]["idleWork"]["worldKey"], current)
        for idx in (0, 4, 5, 6, 7, 8):
            self.assertEqual(data[idx]["original_request_id"], RID)
            self.assertTrue(data[idx]["dispatch_skipped"])
        self.assertEqual(history, ["independent_walk"])
        self.assertEqual(data[9]["status"], "completed")
        self.assertEqual(self.session.ops.count(("result", RID)) - before_attach, 1)
        self.assertEqual(self.session.ops.count(("call", RID)), 1)
        journal = hosted.ActionJournal(Path(self.file).parent / "cortico-actions.sqlite3")
        try:
            self.assertEqual(journal.receipt(BODY, RID), self.unknown)
        finally:
            journal.close()
