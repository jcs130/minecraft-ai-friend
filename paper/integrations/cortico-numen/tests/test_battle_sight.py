"""Hosted attack routing. No live accounts or network access."""
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import patch

from test_field_kit import BODY, History
from test_craft_fence import CraftFence
from agent_mc_harness.models import BodyAction
import gameplay
import hosted


def receipt(text, status="completed"):
    return gameplay.PortResult(status, text, {"id": "qa_shot_01"}, "t100")


BLOCKED = "ok · 2 calls · 0 s\nstdout:\nQD_NUMEN_ATTACK no_clear_sight"
NONE = "ok · 1 call · 0 s\nstdout:\nQD_NUMEN_ATTACK no_target"
HIT = "ok · 4 calls · 3 s\nstderr:\nline 1 numen_hosted.fight.attack: defeated 1/1 requested entities"


class Sight(TestCase):
    def test_sight_and_attack_same_target_once(self):
        lua = gameplay._hostile_lua({"radius": 10, "target": "hostile"})
        self.assertIn('n.scan.entities("hostile",{radius=10})', lua)
        self.assertIn("if i>8 then break end", lua)
        self.assertIn("if n.scan.sight(e).visible==true then n.fight.attack(e); return", lua)
        self.assertEqual(lua.count("fight.attack"), 1)
        self.assertNotIn("walk", lua)
        self.assertNotIn("dig", lua)
        self.assertNotIn("player", lua)
        self.assertIn("radius=16", gameplay._hostile_lua({}))
        self.assertIn("radius=32", gameplay._hostile_lua({"radius": 32}))
        self.assertIn("radius=1.5", gameplay._hostile_lua({"radius": 1.5}))

    def test_untrusted_target_and_radius(self):
        for args in ({"target": "all"}, {"target": "player"}, {"target": "passive"}, {"other": 1},
                     *({"radius": v} for v in [None, False, True, "3", 0, 33, float("inf"), float("nan")])):
            with self.subTest(args=args), self.assertRaises(gameplay.ArgumentError):
                gameplay._hostile_lua(args)

    def test_guard_returns_only_movement_advice(self):
        for message in (BLOCKED, BLOCKED.replace("\n", "\r\n"), "QD_NUMEN_ATTACK no_clear_sight",
                        "stdout:\nQD_NUMEN_ATTACK no_clear_sight\n"):
            with self.subTest(sample=message):
                result = gameplay.measured_hostile(receipt(message))
                self.assertEqual(result.status, "failed")
                self.assertEqual(result.execution_id, "t100")
                self.assertFalse(result.data["effectsApplied"])
                self.assertFalse(result.data["retryWithoutNewEvidence"])
                self.assertEqual(result.data["reason"], "attack_line_obstructed")
                self.assertEqual(result.data["next_safe_read"], "numen_survey")
                self.assertNotIn("minecraft:", result.text)

    def test_interrupted_or_timeout_not_an_effect_claim(self):
        for state in ["unknown", "rejected", "failed", "cancelled", "accepted"]:
            for message in (BLOCKED, NONE, "attack timed out after defeating 0/1 requested entities"):
                raw = receipt(message, state)
                self.assertIs(gameplay.measured_hostile(raw), raw)

    def test_ambiguous_script_never_assumed_hit_or_miss(self):
        for text in (BLOCKED + "\nQD_NUMEN_ATTACK no_target", NONE + "\nextra",
                     "stderr:\nQD_NUMEN_ATTACK no_clear_sight", BLOCKED + "\nstderr:\nwarning",
                     "QD_NUMEN_ATTACK no_target\n" + BLOCKED, "not_stdout:\nQD_NUMEN_ATTACK no_target"):
            result = gameplay.measured_hostile(receipt(text))
            self.assertEqual(result.status, "failed")
            self.assertEqual(result.data["reason"], "attack_result_conflict")
            self.assertNotIn("effectsApplied", result.data)

    def test_native_result_and_old_no_target(self):
        raw = receipt(HIT)
        self.assertIs(gameplay.measured_hostile(raw), raw)
        for line in (NONE, "QD_NUMEN_ATTACK no_target"):
            result = gameplay.measured_hostile(receipt(line))
            self.assertFalse(result.data["effectsApplied"])
            self.assertEqual(result.execution_id, "t100")


class Dispatch(IsolatedAsyncioTestCase):
    asyncSetUp = History.asyncSetUp

    async def test_one_native_call_and_replay_returns_original(self):
        action = BodyAction(request_id="qa_shot_01", verb="attack", args={"target": "hostile", "radius": 10})
        with patch.object(self.body.port, "call", return_value=receipt(BLOCKED)) as send:
            first = await self.body.act(action)
            self.assertEqual(first.status, "failed", first.text)
            self.assertEqual(first.data["reason"], "attack_line_obstructed")
            self.assertEqual(await self.body.result(action.request_id), first)
            self.assertEqual(await self.body.act(action), first)
            send.assert_awaited_once_with("lua", {"code": gameplay._hostile_lua(action.args)}, "qa_shot_01")


class Reconciliation(IsolatedAsyncioTestCase):
    asyncSetUp = CraftFence.asyncSetUp
    attach = CraftFence.attach
    close_port = CraftFence.close_port
    background = CraftFence.background

    async def test_late_same_id_local_receipt(self):
        rid = await self.background("attack", None, "sight", "t76")
        before = list(self.session.ops)
        await hosted.settle_native_head(self.body, self.journal, BODY)
        self.assertEqual(self.journal.receipt(BODY, rid).status, "accepted")
        self.port.ledger.save(rid, "completed", BLOCKED, "t76")
        await hosted.settle_native_head(self.body, self.journal, BODY)
        row = self.journal.receipt(BODY, rid)
        self.assertEqual(row.status, "failed")
        self.assertEqual(row.data["reason"], "attack_line_obstructed")
        self.assertEqual(row.execution_id, "t76")
        changes = self.journal.db.total_changes
        await hosted.settle_native_head(self.body, self.journal, BODY)
        self.assertEqual(self.journal.db.total_changes, changes)
        self.assertEqual(before, self.session.ops)


del History, CraftFence
