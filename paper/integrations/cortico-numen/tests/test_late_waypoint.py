"""A delayed walk is an occupied actuator until both ledgers agree and the current body is idle."""
from contextlib import nullcontext
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase

from test_fenced_walk import Session, BODY, OWNER
import hosted
from fenced_walk import UnresolvedColumns
from minecraft_skills import SEQUENCE, SkillSequence, bounded_goto_code, compile_step, lease_digest

PARENT = "late_sequence_01"
RID = "csk_" + hashlib.sha256(f"{PARENT}:1".encode()).hexdigest()[:36]
WORLD = "minecraft:overworld"
STEP = dict(skill="goto", walkOnly=True, dimension=WORLD, at=[20, 73, 55])


class LateLanding(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.file = Path(tmp.name) / "test.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=tmp.name)))
        await self.attach()
        self.boot = self.port.task_connection
        self.child = compile_step(STEP, RID)
        for op in (hosted.BodyAction(verb="native", name=SEQUENCE, request_id=PARENT, args=dict(steps=[STEP])),
                   self.child):
            self.journal.begin(BODY, op)
        self.entry = dict(skill="goto", request_id=RID, status="accepted", dimension=WORLD, worldKey=WORLD,
                          generation=lease_digest(self.cfg, self.port.boot, self.port.epoch),
                          target=self.child.args, origin_scene=dict(dimension=WORLD, block=[9,75,43]))
        self.origin = self.body.receipt(PARENT, SEQUENCE, "unknown",
            data=dict(steps_completed=0, outcomes=[self.entry], reason="step_not_verified"))
        self.journal.settle(BODY, self.origin)
        wire = bounded_goto_code(self.child.args, legacy=True)
        sig = hashlib.sha256(json.dumps(["lua", {"code": wire}], sort_keys=True).encode()).hexdigest()
        self.port.ledger.begin(RID, sig, self.boot)
        self.port.ledger.save(RID, "completed", "finished near destination", "t72")
        raw = self.port.ledger.get(RID, self.boot)
        self.finished = self.body.receipt(RID, "move", "completed", raw["text"], data=raw["data"])
        self.journal.settle(BODY, self.finished)

    async def attach(self):
        self.cfg, self.journal, self.body = hosted.load_body(self.file)
        self.addCleanup(self.journal.close)
        self.port = self.body.port
        self.session = self.port.session = Session()
        await self.port.open()
        self.addAsyncCleanup(self.close_port, self.port)

    async def close_port(self, port):
        if not port.closing:
            await port.close()

    def verify(self):
        return hosted.stopped_waypoint(self.port, PARENT)

    async def test_two_ledgers_survive_restart_but_never_prove_arrival(self):
        for turn in range(2):
            if turn:
                await self.port.close()
                self.journal.close()
                await self.attach()
            self.assertEqual(self.verify(), STEP["at"])
            self.assertEqual(self.journal.receipt(BODY, PARENT), self.origin)
            columns = UnresolvedColumns(self.journal, BODY)
            self.session.extra_facts["workPending"] = True
            self.assertIsNone(await columns.idle(self.port))
            self.session.extra_facts["workPending"] = False
            self.assertTrue(await columns.idle(self.port))
            self.session.after_read = lambda: setattr(self.port, "owned_epoch", self.port.epoch + 1)
            self.assertIsNone(await columns.idle(self.port))
            self.assertIsNone(self.verify())
            self.port.owned_epoch = self.port.epoch
            self.assertNotIn(("call", RID), self.session.ops)
            self.assertNotIn(("result", RID), self.session.ops)

    async def test_invalid_native_fingerprint_task_window_and_body_fail_closed(self):
        for field, bad in (("body", OWNER), ("status", "accepted"), ("status", "unknown"),
                           ("epoch", "other"), ("task", "not-a-task"), ("fingerprint", "other"),
                           ("text", "other message")):
            with self.subTest(field=field, bad=bad):
                self.port.ledger.db.execute(f"UPDATE calls SET {field}=? WHERE id=?", (bad, RID))
                self.assertIsNone(self.verify())
                self.port.ledger.db.rollback()
        self.port.ledger.begin("sibling_request", "unknown", self.boot)
        self.port.ledger.save("sibling_request", "completed", "", "t72")
        self.assertIsNone(self.verify())

    async def test_ambiguous_witnesses_and_mixed_or_relative_moves_remain_unresolved(self):
        db = self.journal.db
        for changes in (dict(status="unknown"), dict(request_id="other_id"), dict(generation="other"),
                        dict(worldKey="minecraft:aincrad"), dict(target={}), dict(arrival={}),
                        dict(origin_scene=dict(dimension="minecraft:aincrad",block=[9,75,43]))):
            with self.subTest(keys=list(changes)):
                data = self.origin.model_dump(mode="json")
                data["data"]["outcomes"][0].update(changes)
                db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (json.dumps(data), PARENT))
                self.assertIsNone(self.verify())
                db.rollback()
        for steps in ([dict(STEP, at=["~11",73,55])], [dict(STEP, walkOnly=False)], [STEP, STEP]):
            act = self.journal.action(BODY, PARENT).model_dump(mode="json")
            act["args"]["steps"] = steps
            db.execute("UPDATE dispatch SET action=? WHERE id=?", (json.dumps(act), PARENT))
            self.assertIsNone(self.verify())
            db.rollback()
        self.assertEqual(self.verify(), STEP["at"])

    async def test_late_child_completes_from_native_cache_without_rpc_or_parent_settlement(self):
        accepted = self.body.receipt(RID, "move", "accepted",
            data=dict(reason="walk_in_progress", originalRequestId=RID, targetReached=False))
        self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (accepted.model_dump_json(), RID))
        self.journal.db.commit()
        self.assertIsNone(self.verify())
        control = SimpleNamespace(state=lambda:"ready")
        skills = SkillSequence(self.body, self.journal, BODY, control, nullcontext, lambda x:None)
        before = self.session.ops[:]
        await skills.reconcile_last_walk()
        self.assertEqual(self.session.ops, before)
        self.assertEqual(self.journal.receipt(BODY, RID).status, "completed")
        self.assertEqual(self.journal.receipt(BODY, PARENT), self.origin)
        self.assertEqual(self.verify(), STEP["at"])
