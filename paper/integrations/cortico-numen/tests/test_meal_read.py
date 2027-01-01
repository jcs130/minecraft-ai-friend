"""A late task terminal permits only inspection after a verified stop, never a new meal."""
import hashlib
import io
import sqlite3
from contextlib import nullcontext
from types import SimpleNamespace
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from test_fenced_walk import Session, BODY, OWNER
from autonomy import idle_owned_body
import hosted
from meal_read import finished_meal_read, reconcile_finished_meal
from goal_attempts import sequence_goal
from minecraft_skills import SEQUENCE, compile_step
from toolkit import program

PARENT = "test_late_meal"
RID = "csk_" + hashlib.sha256(f"{PARENT}:1".encode()).hexdigest()[:36]
STEP = dict(skill="eat", item="minecraft:bread")


class LateMeal(IsolatedAsyncioTestCase):
    async def attach(self):
        self.cfg, self.journal, self.body = hosted.load_body(self.file)
        self.addCleanup(self.journal.close)
        self.session = Session()
        self.port = self.body.port
        self.port.session = self.session
        await self.body.spawn()
        self.addAsyncCleanup(self.close_port, self.port)

    async def close_port(self, port):
        if not port.closing:
            await port.close()

    async def asyncSetUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.file = Path(temp.name) / "role.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=temp.name)))
        await self.attach()
        parent = hosted.BodyAction(verb="native", request_id=PARENT, name=SEQUENCE, args=dict(steps=[STEP]))
        child = compile_step(STEP, RID)
        self.read = hosted.BodyAction(verb="inventory", request_id="test_inventory_1")
        self.journal.begin(BODY, parent)
        self.journal.begin(BODY, child)
        code = program("eat", child.args)
        digest = hashlib.sha256(json.dumps(["lua", {"code":code}], sort_keys=True).encode()).hexdigest()
        self.port.ledger.begin(RID, digest, self.port.task_connection)
        self.port.ledger.save(RID, "accepted", "waiting", "t12")
        self.journal.settle(BODY, self.body.receipt(RID, "native", "accepted", execution_id="t12"))
        self.journal.settle(BODY, self.body.receipt(PARENT, SEQUENCE, "unknown", data=dict(steps_completed=0,
            outcomes=[dict(skill="eat", request_id=RID, status="accepted")], reason="step_not_verified")))
        self.port.ledger.save(RID, "completed", "No measured counts.", "t12")
        self.assertFalse(finished_meal_read(self.port, PARENT, self.read))
        self.journal.begin(BODY, hosted.BodyAction(verb="stop", request_id="stop_meal"))
        result = await self.port.halt("stop_meal")
        self.assertEqual(result.status, "completed")
        self.journal.settle(BODY, self.body.receipt("stop_meal", "stop", result.status, data=result.data))
        await self.port.close()
        self.journal.close()
        await self.attach()

    def skills_for_recovery(self):
        control = SimpleNamespace(state=lambda: "ready")
        skills = hosted.SkillSequence(self.body, self.journal, BODY, control, nullcontext, lambda _: None)
        skills.attempts.remember(sequence_goal([STEP]), PARENT)
        return skills

    def interrupted_meal(self):
        data = self.port.ledger.get(RID, self.port.task_connection)["data"]
        child = self.journal.receipt(BODY, RID).model_copy(update={"status": "unknown", "data": data})
        parent = self.journal.receipt(BODY, PARENT)
        parent.data["outcomes"][0].update(status="unknown", text=child.text[:240])
        with self.journal.db:
            for row in (child, parent):
                self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=? AND body=?",
                                        (row.model_dump_json(), row.request_id, BODY))
        return self.skills_for_recovery()

    async def test_late_unknown_meal_closes_failure_only_and_preserves_first_receipt(self):
        skills = self.interrupted_meal()
        original = self.journal.receipt(BODY, RID)
        native = self.port.ledger.get(RID, self.port.task_connection)
        self.assertFalse(finished_meal_read(self.port, PARENT, self.read))
        self.assertTrue(await reconcile_finished_meal(skills, lambda: True))
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.assertEqual(skills.state()["reason"], "meal_finished_consumption_unverified")
        self.assertEqual(skills.state()["steps_completed"], 0)
        self.assertEqual(skills.state()["outcomes"][0]["previousStatus"], "unknown")
        self.assertFalse(skills.state()["retry_allowed"])
        final = self.journal.receipt(BODY, RID)
        self.assertEqual(final.data["originalReceipt"], original.model_dump(mode="json"))
        self.assertEqual(final.status, "failed")
        self.assertFalse(final.data["consumptionVerified"])
        self.assertEqual(self.port.ledger.get(RID, self.port.task_connection), native)
        self.assertTrue(idle_owned_body(lambda: True, set(), skills, self.journal, BODY))
        self.assertEqual(skills.submit("avoid_repeat", [STEP])["request_id"], PARENT)
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))

    def measured(self, *, after=20):
        from agent_mc_harness.body.numen import NPC_MEAL_LUA, PortResult, measured_meal
        meal = hosted.BodyAction(verb="native", request_id="real_food", name="nourish", args={})
        self.journal.begin(BODY, meal)
        sig = hashlib.sha256(json.dumps(["lua", {"code": NPC_MEAL_LUA}], sort_keys=True).encode()).hexdigest()
        self.port.ledger.begin(meal.request_id, sig, self.port.task_connection)
        raw = f"stdout:\nQD_NPC_MEAL minecraft:bread 6 5 14 {after}"
        self.port.ledger.save(meal.request_id, "completed", raw, None)
        result = measured_meal(PortResult("completed", raw))
        self.journal.settle(BODY, self.body.receipt(meal.request_id, "native", result.status,
            data=dict(id=meal.request_id, meal=result.data["meal"])))
        self.session.extra_facts.update(health=20, maxHealth=20, food=14, position=[0, 67, 1],
                                        bodyKind="numen", name="Test")

    async def test_new_appetite_requires_an_independent_measured_meal(self):
        from meal_read import fresh_appetite, _appetite_window
        skills = self.interrupted_meal()
        self.assertIsNone(_appetite_window(skills, [STEP]))
        self.measured()
        before = self.journal.receipt(BODY, PARENT)
        self.assertEqual(_appetite_window(skills, [STEP]), (PARENT, "real_food"))
        self.assertIsNone(await fresh_appetite(skills, PARENT, [STEP], lambda: True))
        self.assertIsNone(await fresh_appetite(skills, "new_food", [STEP, STEP], lambda: True))
        self.assertIsNone(await fresh_appetite(skills, "new_food", [STEP], lambda: False))
        self.assertEqual(await fresh_appetite(skills, "new_food", [STEP], lambda: True), PARENT)
        for extra in (dict(food=15), dict(workPending=True), dict(sampledAt=1),
                      dict(health=0), dict(worldKey="minecraft:overworld"), dict(food=True)):
            self.session.extra_facts.update(workPending=False, health=20, food=14)
            self.session.extra_facts.pop("worldKey", None)
            self.session.extra_facts.pop("sampledAt", None)
            self.session.extra_facts.update(extra)
            self.assertIsNone(await fresh_appetite(skills, "new_food", [STEP], lambda: True))
        self.assertEqual(self.journal.receipt(BODY, PARENT), before)
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))

    async def test_concurrent_order_cancels_appetite_proof(self):
        from meal_read import fresh_appetite
        skills = self.interrupted_meal()
        self.measured()
        self.session.after_read = lambda: self.journal.begin(BODY, self.read) if not self.journal.action(
            BODY, self.read.request_id) else None
        self.assertIsNone(await fresh_appetite(skills, "new_food", [STEP], lambda: True))
        self.assertIsNotNone(self.journal.action(BODY, self.read.request_id))

    async def test_never_use_a_newer_unknown_meal_to_lift_a_lock(self):
        from meal_read import _appetite_window
        skills = self.interrupted_meal()
        self.measured()
        self.assertTrue(_appetite_window(skills, [STEP]))
        self.journal.begin(BODY, hosted.BodyAction(verb="native", name="nourish", request_id="never_finished"))
        self.assertIsNone(_appetite_window(skills, [STEP]))

    async def test_small_snack_or_changed_native_record_not_a_boundary(self):
        from meal_read import _appetite_window
        skills = self.interrupted_meal()
        self.measured(after=16)
        self.assertIsNone(_appetite_window(skills, [STEP]))
        with self.port.ledger.db as db:
            db.execute("UPDATE calls SET text=replace(text,'14 16','14 20') WHERE id='real_food'")
        self.assertIsNone(_appetite_window(skills, [STEP]))

    async def test_unknown_requires_task_connection_and_signature(self):
        skills = self.interrupted_meal()
        saved = self.journal.receipt(BODY, RID)
        for bad in (None, {}, {"id": RID}, {**saved.data, "fingerprint": "bad"},
                    {**saved.data, "connection": "foreign"}, {**saved.data, "extra": True}):
            with self.journal.db:
                self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=?",
                    (saved.model_copy(update={"data": bad}).model_dump_json(), RID))
            self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
            self.assertEqual(skills.state()["status"], "unknown")

    async def test_unknown_busy_or_no_control_does_not_close(self):
        skills = self.interrupted_meal()
        self.assertFalse(await reconcile_finished_meal(skills, lambda: False))
        self.session.extra_facts["workPending"] = True
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.session.extra_facts["workPending"] = False
        with self.port.ledger.db:
            self.port.ledger.db.execute("UPDATE calls SET status='accepted' WHERE id=?", (RID,))
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.assertEqual(skills.state()["status"], "unknown")

    async def test_unknown_no_late_work_on_either_side(self):
        skills = self.interrupted_meal()
        with self.port.ledger.db:
            self.port.ledger.db.execute("INSERT INTO calls SELECT 'foreign',body,fingerprint,epoch,task,status,text "
                                        "FROM calls WHERE id='stop_meal'")
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        with self.port.ledger.db:
            self.port.ledger.db.execute("DELETE FROM calls WHERE id='foreign'")
        self.session.after_read = lambda: self.journal.begin(BODY, self.read)
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.assertEqual(skills.state()["status"], "unknown")

    async def test_unknown_verifies_every_stop_even_after_a_long_outage(self):
        skills = self.interrupted_meal()
        for i in range(70):
            rid = f"test_stopped_{i}"
            self.journal.begin(BODY, hosted.BodyAction(verb="stop", request_id=rid))
            result = await self.port.halt(rid)
            self.assertEqual(result.status, "completed")
            self.journal.settle(BODY, self.body.receipt(rid, "stop", result.status, data=result.data))
        with self.port.ledger.db:
            self.port.ledger.db.execute("UPDATE hosted_stops SET pause_confirmed=0 WHERE id=?", (rid,))
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        with self.port.ledger.db:
            self.port.ledger.db.execute("UPDATE hosted_stops SET pause_confirmed=1 WHERE id=?", (rid,))
        self.assertTrue(await reconcile_finished_meal(skills, lambda: True))

    async def test_explicit_confirmed_stop_can_retire_without_reconnecting(self):
        self.interrupted_meal()
        frames = []

        class Control:
            attached = False
            def __init__(self, *args): pass
            def state(self): return "ready"
            async def run(self, **kwargs): pass

        stream = io.StringIO(json.dumps(dict(id="probe", op="act", verb="stop",
                                             request_id="explicit_pause_1", args={})) + "\n")
        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", frames.append),
              patch.object(hosted.sys, "stdin", stream)):
            await hosted.serve(self.file)
        response = next(row for row in frames if row.get("id") == "probe")["result"]
        self.assertEqual(response["status"], "completed")
        journal = hosted.ActionJournal(self.file.parent / "cortico-actions.sqlite3")
        try:
            self.assertEqual(journal.receipt(BODY, PARENT).status, "failed")
            self.assertEqual(journal.receipt(BODY, PARENT).data["reason"],
                             "meal_finished_consumption_unverified")
            self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))
        finally:
            journal.close()

    async def test_close_verification_only_and_never_replay(self):
        skills = self.skills_for_recovery()
        self.journal.begin(BODY, self.read)
        self.journal.settle(BODY, self.body.receipt(self.read.request_id, "inventory", "completed"))
        native = self.port.ledger.get(RID, self.port.task_connection)
        self.assertTrue(await reconcile_finished_meal(skills, lambda: True))
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        current = await skills.read_back(PARENT)
        self.assertEqual((current["status"], current["terminal"], current["steps_completed"]), ("failed", True, 0))
        self.assertEqual(current["reason"], "meal_finished_consumption_unverified")
        self.assertFalse(current["retry_allowed"])
        self.assertTrue(current["outcomes"][0]["effect"]["effectsPossible"])
        child = self.journal.receipt(BODY, RID)
        self.assertEqual((child.status, child.terminal, child.retry_allowed), ("failed", True, False))
        self.assertFalse(child.data["consumptionVerified"])
        self.assertEqual(child.data["originalReceipt"]["status"], "accepted")
        self.assertEqual(self.port.ledger.get(RID, self.port.task_connection), native)
        self.assertEqual(skills.submit(PARENT, [STEP]), current)
        self.assertEqual(skills.submit("different_meal_id", [STEP])["request_id"], PARENT)
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))
        self.assertTrue(idle_owned_body(lambda: True, set(), skills, self.journal, BODY))

    async def test_no_ownership_no_idle_no_recovery(self):
        skills = self.skills_for_recovery()
        self.assertFalse(await reconcile_finished_meal(skills, lambda: False))
        self.session.extra_facts["workPending"] = True
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.session.extra_facts.clear()
        self.session.after_read = self.port.stopping.set
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.port.stopping.clear()
        self.assertEqual(skills.state()["status"], "unknown")
        self.assertEqual(self.journal.receipt(BODY, RID).status, "accepted")

    async def test_never_close_measured_result_or_foreign_attempt(self):
        skills = self.skills_for_recovery()
        self.port.ledger.db.execute("UPDATE calls SET text='QD_NPC_MEAL minecraft:bread 2 1 4 9' WHERE id=?", (RID,))
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.port.ledger.db.execute("UPDATE calls SET text='No measured counts.' WHERE id=?", (RID,))
        skills.attempts.remember(sequence_goal([STEP]), "other_request")
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.assertEqual(skills.state()["status"], "unknown")

    async def test_new_dispatch_during_check_invalidates_proof(self):
        skills = self.skills_for_recovery()
        self.session.after_read = lambda: self.journal.begin(BODY, self.read)
        self.assertFalse(await reconcile_finished_meal(skills, lambda: True))
        self.assertEqual(skills.state()["status"], "unknown")
        self.assertEqual(self.journal.receipt(BODY, RID).status, "accepted")

    async def test_failure_on_parent_rolls_back_child_too(self):
        skills = self.skills_for_recovery()
        self.journal.db.execute("CREATE TEMP TRIGGER refuse_parent BEFORE UPDATE ON dispatch "
                                "WHEN NEW.id='test_late_meal' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            await reconcile_finished_meal(skills, lambda: True)
        self.assertEqual(skills.state()["status"], "unknown")
        self.assertEqual(self.journal.receipt(BODY, RID).status, "accepted")

    async def test_bound_history_only(self):
        self.assertTrue(finished_meal_read(self.port, PARENT, self.read))
        for bad in ({"verb":"move"}, {"verb":"chat"}, {"verb":"native"}, {"args":{"slot":1}}, {"name":"eat"}):
            self.assertFalse(finished_meal_read(self.port, PARENT, self.read.model_copy(update=bad)))
        db = self.port.ledger.db
        for query in ("UPDATE hosted_stops SET pause_confirmed=0",
                      "UPDATE calls SET task='t14' WHERE task='t12'",
                      "UPDATE calls SET fingerprint='invalid' WHERE task='t12'",
                      "UPDATE calls SET status='accepted' WHERE task='t12'"):
            db.execute("SAVEPOINT tamper")
            db.execute(query)
            self.assertFalse(finished_meal_read(self.port, PARENT, self.read), query)
            db.execute("ROLLBACK TO tamper")
            db.execute("RELEASE tamper")
        self.assertFalse(finished_meal_read(self.port, "wrong_parent", self.read))
        self.port.stopping.set()
        self.assertFalse(finished_meal_read(self.port, PARENT, self.read))
        self.port.stopping.clear()

    async def test_inspection_excludes_writes_other_players_and_extra_fields(self):
        for kind in ("party_chat", "invite_partner", "locate_character", "plan_invitation", "meet_partner"):
            bad = self.read.model_copy(update=dict(verb="native", name="adventure_query", args={"kind": kind}))
            self.assertFalse(finished_meal_read(self.port, PARENT, bad))
        for verb, name, args in [("native", "adventure_action", {"kind":"party"}),
                                 ("native", "adventure_query", {"kind":"party","target":"other"}),
                                 ("command", None, {"line":"/mycli guild party status --json"})]:
            bad = self.read.model_copy(update=dict(verb=verb, name=name, args=args))
            self.assertFalse(finished_meal_read(self.port, PARENT, bad))

    async def run_read(self, busy, kind=None):
        self.session.extra_facts["workPending"] = busy
        frames = []

        class Control:
            attached = False
            def __init__(self, *args): pass
            def state(self): return "ready"
            async def run(self, **kwargs): pass

        if kind:
            self.read = self.read.model_copy(update=dict(verb="native", name="adventure_query", args={"kind":kind}))
        stream = io.StringIO(json.dumps(dict(id="probe", op="act", verb=self.read.name or "inventory",
                                             request_id=self.read.request_id, args=self.read.args)) + "\n")
        result = self.body.receipt(self.read.request_id, self.read.verb, "completed")
        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", frames.append),
              patch.object(self.body, "act", return_value=result) as act, patch.object(hosted.sys, "stdin", stream)):
            await hosted.serve(self.file)
        response = next(row for row in frames if row.get("id") == "probe")["result"]
        if busy:
            act.assert_not_awaited()
            self.assertTrue(response["dispatch_skipped"])
        else:
            act.assert_awaited_once_with(self.read)
            self.assertEqual(response["status"], "completed")
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))
        journal = hosted.ActionJournal(self.file.parent / "cortico-actions.sqlite3")
        try:
            for rid, state in [(PARENT, "unknown"), (RID, "accepted")]:
                old = journal.receipt(BODY, rid)
                self.assertEqual((old.status, old.terminal, old.retry_allowed), (state, False, False))
        finally:
            journal.close()

    async def test_fresh_inventory_without_replay(self):
        await self.run_read(False)

    async def test_read_own_party(self):
        await self.run_read(False, "party")

    async def test_read_own_quest(self):
        await self.run_read(False, "quest_status")

    async def test_cannot_read_quest_while_busy(self):
        await self.run_read(True, "quest_status")

    async def test_busy_still_blocked(self):
        await self.run_read(True)
