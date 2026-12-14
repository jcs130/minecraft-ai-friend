"""Recover an interrupted *observation* of a single walk, never the walk itself."""
from contextlib import nullcontext
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock

from test_skills import Body, Control, SkillSequence
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import BodyAction, BodySnapshot


class InterruptedWalkTest(IsolatedAsyncioTestCase):
    body_id = "walk-qa"
    parent = "interrupted_walk"
    world = "minecraft:overworld"
    steps = [{"skill": "goto", "at": [4, 81, 0]}]

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.journal = ActionJournal(Path(temp.name) / "actions.sqlite3")
        self.addCleanup(self.journal.close)
        self.body = Body()
        self.body.port = SimpleNamespace(body=self.body_id)
        self.events = []

    def controller(self):
        return SkillSequence(self.body, self.journal, self.body_id, Control(), nullcontext, self.events.append)

    def observed(self, **changes):
        return BodySnapshot(**{"dimension": self.world, "life_state": "alive",
                               "position": {"x": 4, "y": 81, "z": 0}, **changes})

    async def interrupt(self, steps=None):
        # The child completes, then the third snapshot (arrival) times out before parent save.
        start = await self.body.snapshot()
        self.body.snapshot = AsyncMock(side_effect=[start, start, TimeoutError()])
        sequence = self.controller()
        sequence._check_room = AsyncMock(return_value=True)
        sequence.submit(self.parent, steps or self.steps)
        await sequence.task
        self.before = sequence.state()
        self.assertEqual(self.before["status"], "unknown")
        self.assertEqual(self.before["reason"], "sequence_interrupted_check_original_step_ids")
        self.assertEqual(self.before["outcomes"][0]["status"], "completed")
        self.assertEqual(len(self.body.calls), 1)
        self.child = self.body.calls[0].request_id
        self.body.snapshot = AsyncMock(side_effect=self.observed)
        self.events.clear()
        self.sequence = self.controller()

    async def test_reopen_rechecks_landing_and_never_dispatches_again(self):
        await self.interrupt()
        self.body.snapshot = AsyncMock(side_effect=lambda: self.observed(position={"x": 3.7, "y": 81, "z": 0}))
        child = self.journal.receipt(self.body_id, self.child)
        result = await self.sequence.read_back(self.parent)
        self.assertEqual(result["request_id"], self.parent)
        self.assertEqual((result["status"], result["steps_completed"], result["terminal"]), ("completed", 1, True))
        self.assertEqual(result["outcomes"][0]["arrival"],
                         {"dimension": self.world, "start": [0, 81, 0], "end": [3, 81, 0]})
        self.assertEqual(await self.controller().read_back(), result)
        self.assertEqual(self.journal.receipt(self.body_id, self.child), child)
        self.body.snapshot.assert_awaited_once()
        self.assertEqual(len(self.body.calls), 1)
        self.assertEqual(self.events, [])

    async def test_relative_goal_is_resolved_from_original_origin(self):
        await self.interrupt([{"skill": "goto", "at": ["~4", "~", "~"], "dimension": "overworld"}])
        result = await self.sequence.read_back()
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["outcomes"][0]["target"], {"x": 4, "y": 81, "z": 0})

    async def test_no_recovery_for_unconfirmed_placement_or_stale_sample(self):
        await self.interrupt()
        for changes in ({"life_state": "dead"}, {"dimension": "minecraft:the_nether"},
                        {"position": None}, {"position": {"x": 0, "y": 81, "z": 0}},
                        {"sampled_at": datetime(2020, 1, 1, tzinfo=timezone.utc)}):
            with self.subTest(changes=changes):
                self.body.snapshot = AsyncMock(side_effect=lambda: self.observed(**changes))
                self.assertEqual(await self.sequence.read_back(), self.before)
        self.body.snapshot = AsyncMock(side_effect=TimeoutError())
        self.assertEqual(await self.sequence.read_back(), self.before)
        self.assertEqual(self.controller().state(), self.before)
        self.assertEqual(len(self.body.calls), 1)

    async def test_mismatched_child_and_parent_are_rejected_before_observation(self):
        await self.interrupt()
        mutations = [
            (self.parent, "receipt", "$.data.outcomes[0].request_id", "another_child"),
            (self.parent, "receipt", "$.data.outcomes[0].target.x", 3),
            (self.parent, "receipt", "$.data.outcomes[0].origin_scene.dimension", "minecraft:the_end"),
            (self.parent, "action", "$.args.steps[0].at[0]", 3),
            (self.parent, "action", "$.args.steps[0].dimension", "minecraft:the_end"),
            (self.parent, "receipt", "$.verb", "move"),
            (self.child, "action", "$.request_id", "another_child"),
            (self.child, "action", "$.verb", "stop"),
            (self.child, "action", "$.args.x", 3),
            (self.child, "receipt", "$.request_id", "another_child"),
            (self.child, "receipt", "$.verb", "attack"),
            (self.child, "receipt", "$.terminal", 0),
            (self.child, "receipt", "$.status", "failed"),
        ]
        db = self.journal.db
        for rid, col, path, replacement in mutations:
            with self.subTest(path=path, rid=rid, col=col):
                db.execute(f"UPDATE dispatch SET {col}=json_set({col},?,?) WHERE id=?", (path, replacement, rid))
                try:
                    self.assertEqual((await self.sequence.read_back())["status"], "unknown")
                    self.body.snapshot.assert_not_awaited()
                finally:
                    db.rollback()

    async def test_newer_dispatch_or_changed_controller_cannot_credit_old_destination(self):
        await self.interrupt()
        self.body.port.body = "other"
        self.assertEqual(await self.sequence.read_back(), self.before)
        self.body.snapshot.assert_not_awaited()
        self.body.port.body = self.body_id

        def supersede():
            self.journal.begin(self.body_id, BodyAction(verb="move", request_id="other_walk"))
            return self.observed()

        self.body.snapshot = AsyncMock(side_effect=supersede)
        self.assertEqual(await self.sequence.read_back(), self.before)
        self.assertEqual(await self.controller().read_back(), self.before)
        self.body.snapshot.assert_awaited_once()

    async def test_conflicting_native_evidence_cannot_be_promoted(self):
        await self.interrupt()
        receipt = self.journal.receipt(self.body_id, self.child)
        for data in ({"targetReached": False}, {"originalRequestId": "different_walk"}):
            with self.subTest(data=data):
                self.journal.settle(self.body_id, receipt.model_copy(update={"data": data}))
                self.assertEqual(await self.sequence.read_back(), self.before)
                self.body.snapshot.assert_not_awaited()

    async def test_concurrent_terminal_wins(self):
        await self.interrupt()

        def settle_elsewhere():
            self.sequence.save(self.parent, "failed", 0, self.before["outcomes"], "already_settled")
            return self.observed()

        self.body.snapshot = AsyncMock(side_effect=settle_elsewhere)
        result = await self.sequence.read_back()
        self.assertEqual((result["status"], result["reason"]), ("failed", "already_settled"))

    async def test_recheck_inside_room(self):
        room = {"site": "qa", "runId": "32013ac5-b504-4ac2-8fba-d78ca0b2e2d4", "stage": 1}
        await self.interrupt([{**self.steps[0], "room": room, "dimension": self.world, "walkOnly": True}])
        self.sequence._check_room = AsyncMock(return_value=False)
        self.assertEqual(await self.sequence.read_back(), self.before)
        self.sequence._check_room.assert_awaited_once_with(room, require_inside=True)

    async def test_do_not_run_tail(self):
        await self.interrupt([*self.steps, {"skill": "equip", "item": "stone_pickaxe"}])
        self.assertEqual(await self.sequence.read_back(), self.before)
        self.body.snapshot.assert_not_awaited()
        self.assertEqual(len(self.body.calls), 1)
