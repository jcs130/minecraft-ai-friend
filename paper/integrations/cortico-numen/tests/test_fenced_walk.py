"""Local hosted_body protocol, real stop transitions and both temporary SQLite ledgers."""
import asyncio
import io
import json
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
            reply.structuredContent.update(dict(workPending=False) | self.extra_facts)
        if op == "observe":
            reply.structuredContent.update(self.observe_extra)
        if op == "battlefield" and self.after_read:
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
