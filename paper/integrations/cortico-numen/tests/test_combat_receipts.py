"""No authority is inferred from silence, an older walk or the end of a model turn."""
import hashlib
import json
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from test_field_kit import BODY
import test_field_kit
from test_fenced_walk import Session
from agent_mc_harness.models import BodyAction
import gameplay
import hosted

RID = "test_attack_01"
TIMEOUT = ("The script stopped at line 1 after 2 calls: numen_hosted.fight.attack: timeout — "
           "attack timed out after defeating 0/1 requested entities")


class Evidence(Session):
    def __init__(self):
        super().__init__()
        self.result = dict(id=RID, state="blocked", message=json.dumps(dict(success=False, message=TIMEOUT)))
        self.after_rpc = None

    async def call_tool(self, tool, args):
        if args["op"] == "result":
            self.ops.append(("result", args["id"]))
            if self.after_rpc:
                self.after_rpc()
            return SimpleNamespace(isError=False, structuredContent=self.result)
        assert args["op"] != "call"
        return await super().call_tool(tool, args)


class LostAttack(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        with patch.object(test_field_kit, "RejoinSession", Evidence):
            await test_field_kit.History.asyncSetUp(self)
        await self.body._halt_tasks()  # Drive each original-result check explicitly in this fixture.
        self.port = self.body.port
        self.session.ops.clear()
        act = BodyAction(request_id=RID, verb="attack", args={"radius": 8, "target": "hostile"})
        code = gameplay._hostile_lua(act.args)
        self.sig = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        self.assertIn(self.sig, gameplay.hostile_fingerprints(act.args))
        self.journal.begin(BODY, act)
        self.before = self.body.receipt(RID, "attack", "unknown", data={"reason": "native_rpc_unconfirmed"})
        self.journal.settle(BODY, self.before)
        self.port.ledger.begin(RID, self.sig, self.port.task_connection)

    async def read(self, owns=lambda: True):
        return await hosted.reconcile_attack(self.body, self.journal, BODY, RID, owns)

    def check_pending(self):
        self.assertEqual(self.journal.receipt(BODY, RID), self.before)
        self.assertEqual(self.port.ledger.get(RID, self.port.task_connection)["status"], "unknown")

    async def test_match_one_exact_original(self):
        self.assertEqual(hosted.missed_attack(self.journal, BODY), RID)
        self.assertTrue(await self.read())
        final = self.journal.receipt(BODY, RID)
        self.assertTrue(final.terminal)
        self.assertFalse(final.retry_allowed)
        self.assertEqual(final.status, "rejected")
        self.assertEqual(final.text, TIMEOUT)
        self.assertNotIn("effectsApplied", final.data)
        self.assertEqual(self.port.ledger.get(RID, self.port.task_connection)["status"], "rejected")
        self.assertFalse(await self.read())
        self.assertEqual(self.session.ops, [("facts", None), ("result", RID)])

    async def test_partial_timely_and_foreign_never_resolved_as_success(self):
        row = self.session.result
        busy = "The script stopped at line 1 (numen_hosted.fight.attack) after 2 calls: danger; t40 keeps running."
        for change in ({"id": "different_01"}, {"state": "unknown"}, {"state": "partial"}, {"state": "completed"},
                       {"message": "{}"}, {"message": json.dumps({"success": False, "message": busy})}):
            with self.subTest(change=change):
                self.session.result = row | change
                self.assertFalse(await self.read())
                self.check_pending()

    async def test_stale_lease_or_active_work(self):
        for facts in [{"workPending": True}, {"workPending": None}, {"sampledAt": 0}, {"epoch": -1}]:
            self.session.extra_facts = facts
            self.assertFalse(await self.read())
            self.check_pending()
        self.assertNotIn(("result", RID), self.session.ops)
        self.assertFalse(await self.read(lambda: False))
        self.session.extra_facts = {}
        self.session.after_rpc = lambda: setattr(self.port, "task_connection", "foreign")
        old = self.port.task_connection
        try:
            self.assertFalse(await self.read())
            self.check_pending()
        finally:
            self.port.task_connection = old

    async def test_newer_head_retained(self):
        self.session.after_rpc = lambda: self.journal.begin(BODY, BodyAction(request_id="changed_head", verb="inventory", args={}))
        self.assertFalse(await self.read())
        self.check_pending()
        self.assertIsNone(hosted.missed_attack(self.journal, BODY))

    async def test_conflicting_proof_and_existing_finish(self):
        with self.port.ledger.db:
            self.port.ledger.db.execute("update calls set fingerprint='other' where id=?", (RID,))
        self.assertFalse(await self.read())
        self.assertEqual(self.session.ops, [])
        with self.port.ledger.db:
            self.port.ledger.db.execute("update calls set fingerprint=? where id=?", (self.sig, RID))
        self.port.ledger.save(RID, "completed", "different", None)
        self.assertFalse(await self.read())
        self.assertEqual(self.journal.receipt(BODY, RID), self.before)
        self.assertEqual(self.port.ledger.get(RID, self.port.task_connection)["text"], "different")

    async def test_recover_between_two_local_commits(self):
        self.port.ledger.save(RID, "rejected", TIMEOUT, None)
        self.assertTrue(await self.read())
        self.assertTrue(self.journal.receipt(BODY, RID).terminal)

    async def test_single_poll_lost_response_then_terminal(self):
        self.body.notice_attack(RID)
        self.body.after_poll = lambda: self.body.check_attack(self.journal, BODY, lambda: True)
        with patch.object(hosted.SkillsBody, "poll_once", return_value=0):
            await self.body.poll_once()
            await self.body.poll_once()
        self.assertIsNone(self.body.pending_attack)
        self.assertEqual(self.journal.receipt(BODY, RID).status, "rejected")
        self.assertEqual(self.session.ops, [("facts", None), ("result", RID)])

    async def test_ambiguous_is_bounded_and_no_rearm(self):
        self.session.result["message"] = "incomplete"
        self.body.notice_attack(RID)
        for _ in range(18):
            if self.body.pending_attack:
                self.body.pending_attack = (RID, self.body.pending_attack[1], 0)
            await self.body.check_attack(self.journal, BODY, lambda: True)
            calls = len(self.session.ops)
            self.body.notice_attack(RID)
            await self.body.check_attack(self.journal, BODY, lambda: True)
            self.assertEqual(len(self.session.ops), calls)
        self.assertIsNone(self.body.pending_attack)
        self.assertEqual(self.session.ops.count(("result", RID)), 6)
        self.check_pending()
