"""No item-state inference from a stopped actuator or a server budget error."""
import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from test_fenced_walk import Session, BODY, OWNER
import hosted
from craft_fence import craft_conflict, stopped_recipe
from gameplay import _craft_code
from minecraft_skills import SEQUENCE, compile_step

PARENT = "craft_parent_001"
RID = "csk_" + hashlib.sha256(f"{PARENT}:1".encode()).hexdigest()[:36]
STEP = dict(skill="craft", item="minecraft:crafting_table", count=1, useNearbyTable=False)


class CraftFence(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.file = Path(temp.name) / "role.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=temp.name)))
        await self.attach()
        parent = hosted.BodyAction(verb="native", request_id=PARENT, name=SEQUENCE, args=dict(steps=[STEP]))
        child = compile_step(STEP, RID)
        for action in (parent, child):
            self.journal.begin(BODY, action)
        code = _craft_code(STEP["item"], 1, close_after=True)
        fingerprint = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        self.port.ledger.begin(RID, fingerprint, self.port.task_connection)
        self.journal.settle(BODY, self.body.receipt(RID, "native", "unknown",
            data=dict(reason="native_rpc_unconfirmed", errorType="RuntimeError")))
        self.journal.settle(BODY, self.body.receipt(PARENT, SEQUENCE, "unknown", data=dict(steps_completed=0,
            outcomes=[dict(skill="craft", request_id=RID, status="unknown")], reason="step_not_verified")))
        self.assertFalse(stopped_recipe(self.port, PARENT))
        self.journal.begin(BODY, hosted.BodyAction(verb="stop", request_id="stop_recipe"))
        result = await self.port.halt("stop_recipe")
        self.assertEqual(result.status, "completed")
        self.journal.settle(BODY, self.body.receipt("stop_recipe", "stop", result.status, data=result.data))
        self.assertFalse(stopped_recipe(self.port, PARENT))
        await self.port.close()
        self.journal.close()
        await self.attach()

    async def attach(self):
        self.cfg, self.journal, self.body = hosted.load_body(self.file)
        self.addCleanup(self.journal.close)
        self.session = Session()
        self.port = self.body.port
        self.port.session = self.session
        await self.port.open()
        self.addAsyncCleanup(self.close_port, self.port)

    async def close_port(self, port):
        if not port.closing:
            await port.close()

    async def test_stopped_walk_requires_exact_native_completion_and_protects_old_target(self):
        from minecraft_skills import bounded_goto_code
        # Replace only the isolated craft fixture with a completed walk followed
        # by a confirmed pause. Its higher-level goal was never witnessed.
        step = dict(skill="goto", at=[10, 72, 30], dimension="minecraft:overworld", walkOnly=True)
        child = compile_step(step, RID)
        upper = self.journal.db
        lower = self.port.ledger.db
        boot = lower.execute("SELECT epoch FROM calls WHERE id=?", (RID,)).fetchone()[0]
        code = bounded_goto_code(child.args, legacy=True)
        fmt = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        lower.execute("UPDATE calls SET fingerprint=?, status='completed' WHERE id=?", (fmt, RID))
        entry = dict(skill="goto", request_id=RID, status="unknown", dimension=step["dimension"],
                     worldKey=step["dimension"], generation="original", target=child.args,
                     origin_scene=dict(dimension=step["dimension"], block=[0,80,3]))
        parent = hosted.BodyAction(verb="native", request_id=PARENT, name=SEQUENCE, args=dict(steps=[step]))
        receipts = [self.body.receipt(PARENT, SEQUENCE, "unknown", data=dict(steps_completed=0,
                   outcomes=[entry], reason="arrival_position_unverified")),
                    self.body.receipt(RID, "move", "completed", data=dict(connection=boot, fingerprint=fmt))]
        for act, result in zip((parent, child), receipts):
            upper.execute("UPDATE dispatch SET action=?,receipt=? WHERE id=?",
                          (act.model_dump_json(), result.model_dump_json(), act.request_id))
        upper.commit()
        lower.commit()
        changes = (upper.total_changes, lower.total_changes)
        self.assertEqual(hosted.stopped_waypoint(self.port, PARENT), step["at"])
        blocked = {PARENT: step["at"]}
        self.assertEqual(hosted.landing_conflict(dict(x=14, z=30), blocked), PARENT)
        self.assertIsNone(hosted.landing_conflict(dict(x=15,z=30), blocked))
        self.assertEqual(changes, (upper.total_changes, lower.total_changes))
        for database, sql in ((lower, "UPDATE calls SET task='t2' WHERE status='completed'"),
                              (lower, "UPDATE hosted_stops SET pause_confirmed=0"),
                              (lower, "UPDATE calls SET fingerprint='changed'"),
                              (upper, "UPDATE dispatch SET receipt=null WHERE id='stop_recipe'")):
            database.execute("SAVEPOINT negative")
            database.execute(sql)
            self.assertIsNone(hosted.stopped_waypoint(self.port, PARENT))
            database.execute("ROLLBACK TO negative")
            database.execute("RELEASE negative")
        self.assertEqual(hosted.stopped_waypoint(self.port, PARENT), step["at"])

    async def test_requires_both_ledgers_exact_launch_and_current_lease(self):
        self.assertTrue(stopped_recipe(self.port, PARENT))
        self.assertFalse(stopped_recipe(self.port, PARENT + "x"))
        self.port.stopping.set()
        self.assertFalse(stopped_recipe(self.port, PARENT))
        self.port.stopping.clear()
        db = self.port.ledger.db
        for sql in ("UPDATE hosted_stops SET pause_confirmed=0",
                    "UPDATE calls SET task='t1' WHERE status='unknown'",
                    "UPDATE calls SET fingerprint='different' WHERE status='unknown'",
                    "UPDATE calls SET status='accepted' WHERE status='unknown'",
                    "UPDATE calls SET epoch='elsewhere' WHERE status='unknown'"):
            db.execute("SAVEPOINT tamper")
            db.execute(sql)
            self.assertFalse(stopped_recipe(self.port, PARENT), sql)
            db.execute("ROLLBACK TO tamper")
            db.execute("RELEASE tamper")
        self.assertTrue(stopped_recipe(self.port, PARENT))

    async def test_new_sequence_direct_manual_grid_and_composite_replay_blocked(self):
        for attempt in (dict(steps=[dict(STEP, count=2)]), dict(verb="craft"), dict(verb="craft_torches"),
                        dict(steps=[{"skill": "survey"}, {"skill": "craft", "grid": []}])):
            result = craft_conflict(self.journal, BODY, "new_craft_01", **attempt)
            self.assertEqual(result["original_request_id"], RID)
            self.assertTrue(result["dispatch_skipped"])
            self.assertFalse(result["retry_allowed"])
        self.assertIsNone(craft_conflict(self.journal, OWNER, "other_body", verb="craft"))
        self.assertIsNone(craft_conflict(self.journal, BODY, "survey_001", steps=[{"skill": "survey"}]))

    async def replay(self, busy):
        self.session.extra_facts["workPending"] = busy
        frames = []

        class Control:
            attached = False
            def __init__(self, *args): pass
            def state(self): return "ready"
            async def run(self, **kwargs): pass

        stream = io.StringIO(json.dumps({"id": "probe", "op": "recovery_check"}) + "\n")
        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", frames.append),
              patch.object(hosted.sys, "stdin", stream)):
            await hosted.serve(self.file)
        self.assertEqual(next(row for row in frames if row.get("id") == "probe")["result"]["idle"], not busy)
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))
        journal = hosted.ActionJournal(self.file.parent / "cortico-actions.sqlite3")
        try:
            for rid in (PARENT, RID):
                original = journal.receipt(BODY, rid)
                self.assertEqual((original.status, original.terminal, original.retry_allowed), ("unknown", False, False))
        finally:
            journal.close()

    async def test_idle_without_dispatch_or_rewriting_receipts(self):
        await self.replay(False)

    async def test_busy_native_body_stays_blocked(self):
        await self.replay(True)
