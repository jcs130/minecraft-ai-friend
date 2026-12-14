"""Cross-world, lease and delayed result regressions for the stdio adapter."""
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock

from test_skills import Body, Control, SkillSequence
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import ActionReceipt, BodyAction, BodySnapshot
from minecraft_skills import observation_scope


WORLD = "minecraft:aincrad"
UID = "04e239cd-e28d-4f49-9f21-31d07cf8750f"


class WorldEvidenceTest(TestCase):
    def setUp(self):
        self.port = SimpleNamespace(
            cfg={"bodyId": UID, "serverId": "fixture", "name": "Test"}, boot="fixture-boot",
            epoch=2, owned_epoch=2, body=UID, attached=True, lease_mode="harness",
            closing=False, lost=False, transport_recovering=False)

    def scope(self, **updates):
        facts = dict(protocol="qiandengji-hosted-body/v1", bodyKind="numen", roleUuid=UID, ready=True,
                     mode="harness", fenced=True, serverId="fixture", name="Test", epoch=2,
                     dimension=WORLD, position=[1, 81, 2])
        facts.update(updates)
        return observation_scope(self.port, BodySnapshot(dimension=WORLD, position=dict(x=1, y=81, z=2),
                                                         raw={"facts": facts}))

    def test_level_key_and_private_generation(self):
        legacy = self.scope()
        typed = self.scope(worldKey=WORLD, worldUuid=UID, dimensionType="minecraft:overworld", instanceId="r:A")
        self.assertEqual((legacy["worldKey"], legacy["instanceId"], legacy["worldUuid"]), (WORLD, None, None))
        self.assertEqual((typed["worldKey"], typed["worldUuid"], typed["instanceId"]), (WORLD, UID, "r:A"))
        self.assertEqual(legacy["generation"], typed["generation"])
        self.assertNotIn(self.port.boot, str(typed))
        self.port.boot = "different-controller"
        self.assertNotEqual(self.scope()["generation"], typed["generation"])

    def test_unknown_identity_is_never_inferred(self):
        for update in ({"worldKey": None}, {"dimensionType": WORLD}, {"worldKey": "minecraft:overworld"},
                       {"roleUuid": "other"}, {"serverId": "other"}, {"name": "other"}, {"epoch": 3},
                       {"protocol": None}, {"bodyKind": "maid"}, {"ready": False}, {"fenced": False},
                       {"mode": "manual"}, {"worldUuid": "broken"}, {"instanceId": ""},
                       {"dimension": None}, {"position": [1, 80, 2]}):
            with self.subTest(update=update), self.assertRaises(ValueError):
                self.scope(**update)
        self.port.owned_epoch = 1
        with self.assertRaises(ValueError):
            self.scope()


class BeforeDispatchTest(IsolatedAsyncioTestCase):
    async def test_unverified_lease_or_unavailable_world_has_no_pending_write(self):
        with TemporaryDirectory() as tmp:
            ledger = ActionJournal(Path(tmp) / "preflight.sqlite3")
            try:
                steps = [{"skill": "goto", "at": [4, 81, 0]}]
                for i, error in enumerate([ValueError("unverified_world_key"), TimeoutError()]):
                    body = Body()
                    body.snapshot = AsyncMock(side_effect=error)
                    sequence = SkillSequence(body, ledger, UID, Control(), nullcontext, lambda _: None)
                    sequence.submit("preflight" + str(i), steps)
                    await sequence.task
                    result = sequence.state()
                    self.assertEqual((result["status"], result["terminal"], body.calls), ("rejected", True, []))
            finally:
                ledger.close()

    async def test_loss_before_next_step_keeps_only_completed_work(self):
        with TemporaryDirectory() as tmp:
            ledger = ActionJournal(Path(tmp) / "partial.sqlite3")
            try:
                body = Body()
                before = await body.snapshot()
                body.snapshot = AsyncMock(side_effect=[before, before, before, TimeoutError()])
                sequence = SkillSequence(body, ledger, UID, Control(), nullcontext, lambda _: None)
                sequence.submit("partial-qa", [{"skill": "goto", "at": [0, 81, 0]},
                                               {"skill": "goto", "at": [2, 81, 0]}])
                await sequence.task
                result = sequence.state()
                self.assertEqual((result["status"], result["terminal"], result["steps_completed"]),
                                 ("failed", True, 1))
                self.assertEqual(len(body.calls), 1)
            finally:
                ledger.close()


class LateWalkTest(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.ledger = ActionJournal(Path(tmp.name) / "qa.sqlite3")
        self.addCleanup(self.ledger.close)
        self.body = Body(outcome="unknown")
        self.scope = dict(worldKey="minecraft:overworld", generation="original", instanceId="first", worldUuid=UID)
        self.body.observation_scope = lambda sample: dict(self.scope)
        self.sequence = SkillSequence(self.body, self.ledger, UID, Control(), nullcontext, lambda event: None)
        self.sequence.submit("parent-qa", [{"skill": "goto", "at": [4, 81, 0], "dimension": "overworld"}])
        await self.sequence.task
        self.child, = self.body.calls
        self.body.position = self.child.args
        self.done = ActionReceipt(request_id=self.child.request_id, verb="move", status="completed", terminal=True)
        self.ledger.settle(UID, self.done)
        self.body.result = AsyncMock(side_effect=AssertionError("must use the original receipt"))

    async def check_unknown(self):
        self.assertEqual((await self.sequence.read_back("parent-qa"))["status"], "unknown")
        self.assertEqual(self.body.calls, [self.child])

    async def test_lease_and_world_identity_are_bound_at_dispatch(self):
        original = dict(self.scope)
        for update in (dict(worldKey=WORLD), dict(generation="after-reconnect"), dict(worldUuid=None),
                       dict(instanceId="second"), dict(instanceId=None)):
            self.scope = {**original, **update}
            await self.check_unknown()
        self.scope = original
        self.assertEqual((await self.sequence.read_back("parent-qa"))["status"], "completed")
        self.assertEqual(self.body.calls, [self.child])

    async def test_user_hint_and_equal_coordinates_do_not_repair_missing_evidence(self):
        for field in ("dimension", "worldKey", "generation", "origin_scene", "target"):
            with self.subTest(field=field):
                original = self.ledger.receipt(UID, "parent-qa")
                changed = original.model_copy(deep=True)
                del changed.data["outcomes"][0][field]
                self.ledger.settle(UID, changed)
                await self.check_unknown()
                self.ledger.settle(UID, original)

    async def test_wrong_or_negative_native_evidence(self):
        for data in ({"world_key": WORLD}, {"worldKey": None}, {"targetReached": False},
                     {"generation": "other"}, {"instanceId": "other"}, {"worldUuid": "other"},
                     {"originalRequestId": "different"}):
            self.ledger.settle(UID, self.done.model_copy(update={"data": data}))
            await self.check_unknown()

    async def test_dead_body_at_destination_and_lease_change_during_read(self):
        async def dead():
            return BodySnapshot(life_state="dead", dimension="minecraft:overworld", position=self.child.args)
        snapshot, self.body.snapshot = self.body.snapshot, dead
        await self.check_unknown()
        self.body.snapshot = snapshot

        async def transfer(*args, **kwargs):
            self.scope["generation"] = "changed"
            return True
        self.sequence._check_room = transfer
        await self.check_unknown()

    async def test_later_action_cannot_prove_past_landing(self):
        self.ledger.begin(UID, self.child.model_copy(update={"request_id": "different-move"}))
        await self.check_unknown()

    async def test_only_verified_inventory_read_can_be_skipped(self):
        lookup = BodyAction(request_id="inventory-qa", verb="inventory")
        self.ledger.begin(UID, lookup)
        await self.check_unknown()
        self.ledger.settle(UID, ActionReceipt(request_id=lookup.request_id, verb="inventory",
                                              status="completed", terminal=True))
        self.assertEqual((await self.sequence.read_back("parent-qa"))["status"], "completed")
        self.assertEqual(self.body.calls, [self.child])
