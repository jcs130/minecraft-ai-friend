"""A native find may finish walking without ever verifying the requested target."""
import hashlib
import json
import sqlite3
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase

import hosted
import test_meal_read as meal
from test_fenced_walk import BODY, OWNER
from goal_attempts import sequence_goal
from meal_read import finished_meal_read, reconcile_finished_find, reconcile_finished_meal
from minecraft_skills import SEQUENCE, compile_step
from toolkit import program

PARENT = "test_find_single"
RID = "csk_" + hashlib.sha256(f"{PARENT}:1".encode()).hexdigest()[:36]
STEP = dict(skill="find", target="minecraft:zombie", direction="east", distance=16)


class LateFind(IsolatedAsyncioTestCase):
    attach = meal.LateMeal.attach
    close_port = meal.LateMeal.close_port

    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.file = Path(tmp.name) / "role.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=tmp.name)))
        await self.attach()
        parent = hosted.BodyAction(verb="native", request_id=PARENT, name=SEQUENCE, args=dict(steps=[STEP]))
        child = compile_step(STEP, RID)
        self.journal.begin(BODY, parent)
        self.journal.begin(BODY, child)
        code = program("travel", child.args["arguments"])
        digest = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        self.port.ledger.begin(RID, digest, self.port.task_connection)
        self.port.ledger.save(RID, "completed", "Arrived near the waypoint.", "t12")
        effect = dict(connection=self.port.task_connection, fingerprint=digest)
        text = "Native outcome unverified."
        self.journal.settle(BODY, self.body.receipt(RID, "native", "unknown", text=text, data=effect, execution_id="t12"))
        self.journal.settle(BODY, self.body.receipt(PARENT, SEQUENCE, "unknown", data=dict(steps_completed=0,
            outcomes=[dict(skill="find", request_id=RID, status="unknown", text=text, effect=effect)],
            reason="step_not_verified")))
        await self.stop("stop_find")
        await self.port.close()
        self.journal.close()
        await self.attach()
        self.skills = hosted.SkillSequence(self.body, self.journal, BODY, SimpleNamespace(state=lambda: "ready"),
                                          nullcontext, lambda _: None)

    async def stop(self, name):
        self.journal.begin(BODY, hosted.BodyAction(verb="stop", request_id=name))
        result = await self.port.halt(name)
        self.assertEqual(result.status, "completed")
        self.journal.settle(BODY, self.body.receipt(name, "stop", result.status, data=result.data))

    async def test_find_never_grants_meal_or_goal_and_cannot_replay(self):
        self.assertIsNone(sequence_goal([STEP]))
        self.assertFalse(await reconcile_finished_meal(self.skills, lambda: True))
        read = hosted.BodyAction(verb="inventory", request_id="test_read")
        self.assertFalse(finished_meal_read(self.port, PARENT, read))
        before = self.port.ledger.get(RID, self.port.task_connection)
        self.assertTrue(await reconcile_finished_find(self.skills, lambda: True))
        result = self.skills.state()
        self.assertEqual((result["status"], result["steps_completed"]), ("failed", 0))
        self.assertEqual(result["reason"], "find_finished_target_unverified")
        child = self.journal.receipt(BODY, RID)
        self.assertEqual((child.terminal, child.retry_allowed, child.data["targetVerified"]), (True, False, False))
        self.assertEqual(child.data["originalReceipt"]["status"], "unknown")
        self.assertEqual(self.port.ledger.get(RID, self.port.task_connection), before)
        self.assertEqual(self.skills.submit(PARENT, [STEP]), result)
        self.assertFalse(await reconcile_finished_find(self.skills, lambda: True))
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))

    async def test_stale_or_busy_or_moved_lease_refused(self):
        self.assertFalse(await reconcile_finished_find(self.skills, lambda: False))
        self.session.extra_facts["workPending"] = True
        self.assertFalse(await reconcile_finished_find(self.skills, lambda: True))
        self.session.extra_facts.clear()
        self.session.after_read = self.port.stopping.set
        self.assertFalse(await reconcile_finished_find(self.skills, lambda: True))
        self.assertEqual(self.skills.state()["status"], "unknown")

    async def test_proof_binds_task_signature_marker_and_stop(self):
        db = self.port.ledger.db
        for change in ("task='t10'", "fingerprint='foreign'", "text='QD_TOOLKIT_OK found'", "status='accepted'"):
            with self.subTest(change=change):
                db.execute("SAVEPOINT corrupt_fixture")
                db.execute("UPDATE calls SET " + change + " WHERE id=?", (RID,))
                self.assertFalse(await reconcile_finished_find(self.skills, lambda: True))
                db.execute("ROLLBACK TO corrupt_fixture")
                db.execute("RELEASE corrupt_fixture")
        db.execute("UPDATE hosted_stops SET pause_confirmed=0")
        self.assertFalse(await reconcile_finished_find(self.skills, lambda: True))

    async def test_rechecks_journal_after_idle_probe(self):
        read = hosted.BodyAction(verb="inventory", request_id="test_race")
        self.session.after_read = lambda: self.journal.begin(BODY, read)
        self.assertFalse(await reconcile_finished_find(self.skills, lambda: True))
        self.assertEqual(self.journal.receipt(BODY, RID).status, "unknown")

    async def test_atomic_rollback(self):
        self.journal.db.execute("CREATE TRIGGER abort_parent BEFORE UPDATE ON dispatch WHEN OLD.id='test_find_single' "
                                "BEGIN SELECT RAISE(ABORT,'simulated fault'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            await reconcile_finished_find(self.skills, lambda: True)
        self.assertEqual(self.journal.receipt(BODY, RID).status, "unknown")
        self.assertEqual(self.skills.state()["status"], "unknown")
