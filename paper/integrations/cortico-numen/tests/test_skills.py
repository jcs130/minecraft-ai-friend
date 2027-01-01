from contextlib import nullcontext
import asyncio
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from minecraft_skills import SkillSequence, SkillsBody, compile_step, is_no_path
from extended_skills import EXTENDED, measured_extended
from gameplay import ArgumentError, _craft_code, _craft_parameters, _craft_receipt
from native_activity import measured_activity
from toolkit import METHODS, method_source, program
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.body.numen import PortResult
from agent_mc_harness.models import ActionReceipt, BodySnapshot, Scope
from agent_mc_harness.body.hosted_mcp import HostedMcpPort


WALK_BUDGET = (
    "blocked: got within 40.0 blocks of -441,67,-393 (now on the ground at y=74). "
    "found no path to target (from -473, 74, -416 toward -441, 67, -393, about 40 blocks away; "
    "the search used up its budget before finding one, so this is not proof there is none; "
    "nearest to the target, stepping up at -622,64,-393 (air) was ruled out: changing it is refused; "
    "going to a nearer place in that direction first gets further)."
)


class Body:
    def __init__(self, outcome="completed"):
        self.calls = []
        self.outcome = outcome
        self.text = ""
        self.position = {"x": 0, "y": 81, "z": 0}

    async def snapshot(self):
        return BodySnapshot(life_state="alive", dimension="minecraft:overworld", position=self.position)

    def observation_scope(self, sample):
        return dict(worldKey=sample.dimension, worldUuid=None, instanceId=None, generation="synthetic-lease")

    def restore_request(self, action):
        self.original = action

    async def result(self, request_id):
        self.queried = request_id
        return ActionReceipt(request_id=request_id, verb=self.original.verb,
                             status="rejected", terminal=True, text="no_path")

    async def act(self, action):
        self.calls.append(action)
        if self.outcome == "wait":
            await asyncio.Event().wait()
        if self.outcome == "completed" and action.verb == "move":
            self.position = action.args
        return ActionReceipt(request_id=action.request_id, verb=action.verb,
                             status=self.outcome, terminal=self.outcome not in {"accepted", "unknown"},
                             text=self.text)


class Control:
    def state(self):
        return "ready"


class SequenceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.journal = ActionJournal(Path(self.tmp.name) / "actions.sqlite3")
        self.addCleanup(self.journal.close)
        self.body = Body()
        self.sent = []
        self.steps = [{"skill": "goto", "at": [1, 81, 1]}, {"skill": "equip", "item": "stone_sword"}]
        self.sequence = self.controller()

    def controller(self):
        return SkillSequence(self.body, self.journal, "synthetic-qa", Control(), nullcontext, self.sent.append)

    async def test_partial_recipe_is_a_measured_effect_not_a_blank_attempt(self):
        steps = [dict(skill="craft", item="stick", count=8)]
        async def partial(action):
            self.body.calls.append(action)
            return ActionReceipt(request_id=action.request_id, verb=action.verb, status="completed", terminal=True,
                                 data=dict(kind="craft", recipeId="minecraft:stick", requested=8, crafted=4,
                                           carrying=7, remaining=4, goalStatus="partial", ignoredField="private"))
        self.body.act = partial
        self.sequence.submit("craft_partial_01", steps)
        await self.sequence.task
        view = self.sequence.state()
        self.assertEqual(view["reason"], "requested_craft_quantity_not_verified")
        effect = view["outcomes"][0]["effect"]
        self.assertEqual((effect["crafted"], effect["remaining"]), (4, 4))
        self.assertNotIn("ignoredField", effect)
        self.sequence = self.controller()
        retry = self.sequence.submit("craft_partial_02", steps)
        self.assertEqual(retry["reason"], "same_sequence_already_changed_world_resume_only_remaining_steps")
        self.assertEqual(len(self.body.calls), 1)

    def delayed_walk(self, *, finish=None, bad_id=False, after=None, status="completed"):
        self.body.outcome = "accepted"
        probes = []

        async def result(rid):
            probes.append(rid)
            if after:
                after(len(probes))
            if len(probes) == finish:
                if status == "completed":
                    self.body.position = dict(self.body.calls[0].args)
                return ActionReceipt(request_id=rid, verb="move", status=status,
                                     terminal=status != "unknown")
            return ActionReceipt(request_id=rid, verb="move", status="accepted", terminal=False,
                                 data={"reason": "walk_in_progress", "targetReached": False,
                                       "originalRequestId": "foreign" if bad_id else rid})
        self.body.result = result
        return probes

    async def test_long_walk_waits_for_its_first_dispatch_and_verifies_arrival(self):
        probes = self.delayed_walk(finish=16)
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock) as delay:
            self.sequence.submit("long_path", [{"skill": "goto", "at": [43, 81, 43]}])
            await self.sequence.task
        self.assertEqual(len(self.body.calls), 1)
        self.assertEqual(probes, [self.body.calls[0].request_id] * 16)
        self.assertEqual([c.args[0] for c in delay.await_args_list], [0.6] * 12 + [2.0] * 4)
        view = self.sequence.state()
        self.assertEqual(view["status"], "completed")
        self.assertEqual(view["outcomes"][0]["arrival"]["end"], [43, 81, 43])
        self.assertEqual(len(self.sent), 1)

    async def test_long_walk_still_bounded_and_tail_never_runs_on_uncertainty(self):
        probes = self.delayed_walk()
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock):
            self.sequence.submit("bounded", self.steps)
            await self.sequence.task
        self.assertEqual(len(probes), 24)
        self.assertEqual(self.sequence.state()["status"], "unknown")
        self.assertEqual(len(self.body.calls), 1)

    async def test_unlinked_progress_cannot_extend_wait(self):
        probes = self.delayed_walk(bad_id=True)
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock):
            self.sequence.submit("unlinked", self.steps)
            await self.sequence.task
        self.assertEqual(len(probes), 12)
        self.assertEqual(self.sequence.state()["status"], "unknown")
        self.assertEqual(len(self.body.calls), 1)

    async def test_reject_after_default_wait_stops_tail(self):
        probes = self.delayed_walk(finish=14, status="rejected")
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock):
            self.sequence.submit("late_refusal", self.steps)
            await self.sequence.task
        self.assertEqual(len(probes), 14)
        self.assertEqual(self.sequence.state()["status"], "failed")
        self.assertEqual(len(self.body.calls), 1)

    async def test_extended_wait_stops_at_control_change(self):
        def pause(count):
            if count == 13:
                self.sequence.control.state = lambda: "recovering"
        probes = self.delayed_walk(after=pause)
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock):
            self.sequence.submit("paused", self.steps)
            await self.sequence.task
        self.assertEqual(len(probes), 13)
        self.assertEqual(self.sequence.state()["status"], "unknown")
        self.assertEqual(len(self.body.calls), 1)

    async def test_foreign_terminal_cannot_settle_step(self):
        self.body.outcome = "accepted"
        self.body.result = AsyncMock(return_value=ActionReceipt(
            request_id="foreign", verb="move", status="completed", terminal=True))
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock):
            self.sequence.submit("wrong_result", self.steps)
            await self.sequence.task
        self.assertEqual(self.sequence.state()["status"], "unknown")
        self.assertIsNone(self.journal.receipt("synthetic-qa", "foreign"))
        self.assertEqual(len(self.body.calls), 1)

    async def test_reattach_reads_only_the_original_locally_rejected_walk(self):
        self.delayed_walk()
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock):
            self.sequence.submit("on_reconnect", self.steps[:1])
            await self.sequence.task
        rid = self.body.calls[0].request_id
        port = HostedMcpPort(dict(bodyId="synthetic-qa", endpoint="http://127.0.0.1:1/mcp",
                                  journalDirectory=self.tmp.name))
        self.addCleanup(port.ledger.close)
        port.rpc = AsyncMock(side_effect=AssertionError("unexpected network call"))
        port.ledger.begin(rid, "signature", "old-connection")
        self.body = SkillsBody(port, scope=Scope(realm="qa", account="owner", agent="cortico", character="body"))
        self.body._set_state("ready")
        reopened = self.controller()
        self.sent.clear()
        await reopened.reconcile_last_walk()
        self.assertEqual(reopened.state()["status"], "unknown")
        port.ledger.save(rid, "rejected", "no_path", None)
        port.body = "unrelated"
        await reopened.reconcile_last_walk()
        self.assertEqual(reopened.state()["status"], "unknown")
        port.body = "synthetic-qa"
        await reopened.reconcile_last_walk()
        await reopened.reconcile_last_walk()
        self.assertEqual(reopened.state()["status"], "failed")
        self.assertEqual(reopened.state()["steps_completed"], 0)
        self.assertEqual(reopened.state()["outcomes"][0]["status"], "rejected")
        self.assertIn("no_path_scene", reopened.state()["outcomes"][0])
        self.assertEqual(self.journal.receipt("synthetic-qa", rid).status, "rejected")
        self.assertEqual(self.sent, [])
        port.rpc.assert_not_awaited()

    async def test_reconnect_never_resumes_a_multistep_sequence(self):
        self.delayed_walk()
        with patch("minecraft_skills.asyncio.sleep", new_callable=AsyncMock):
            self.sequence.submit("no_resume", self.steps)
            await self.sequence.task
        reopened = self.controller()
        await reopened.reconcile_last_walk()
        self.assertEqual(reopened.state()["status"], "unknown")
        self.assertEqual(len(self.body.calls), 1)

    async def test_arrival_uses_actual_observed_cell_and_not_requested_target(self):
        async def short_step(action):
            self.body.position = {"x": -0.25, "y": 81, "z": 1}
            return ActionReceipt(request_id=action.request_id, verb="move", status="completed", terminal=True)

        self.body.act = short_step
        self.sequence.submit("observed_point", [{"skill": "goto", "at": [-1, 81, 2]}])
        await self.sequence.task
        view = self.sequence.state()
        self.assertEqual(view["status"], "completed")
        self.assertEqual(view["outcomes"][0]["arrival"],
                         {"dimension": "minecraft:overworld", "start": [0, 81, 0], "end": [-1, 81, 1]})
        self.assertEqual(self.controller().state("observed_point"), view)

    async def test_walk_ended_but_player_slid_down_ladder(self):
        async def slide(action):
            self.body.position = dict(x=-9.5, y=24, z=17.3)
            return ActionReceipt(request_id=action.request_id, verb="move", status="completed", terminal=True)
        self.body.act = slide
        self.sequence.submit("stairs_missed", [dict(skill="goto", at=[-10, 68, 17], walkOnly=True)])
        await self.sequence.task
        row = self.sequence.state()
        self.assertEqual((row["status"], row["reason"], row["steps_completed"]),
                         ("failed", "walk_landing_changed", 0))
        self.assertEqual(row["outcomes"][0]["landing"]["block"], [-10, 24, 17])
        self.assertNotIn("arrival", row["outcomes"][0])
        self.assertEqual(self.controller().state(), row)

    async def test_unverified_level_cannot_certify_landing_or_miss(self):
        async def changed(action):
            self.body.snapshot = AsyncMock(return_value=BodySnapshot(
                life_state="alive", dimension="minecraft:the_end", position=dict(x=4,y=7,z=9)))
            return ActionReceipt(request_id=action.request_id, verb="move", status="completed", terminal=True)
        self.body.act = changed
        self.sequence.submit("wrong_world", [dict(skill="goto", at=[4, 68, 9], walkOnly=True)])
        await self.sequence.task
        row = self.sequence.state()
        self.assertEqual(row["status"], "unknown")
        self.assertNotIn("arrival", row["outcomes"][0])
        self.assertNotIn("landing", row["outcomes"][0])

    async def test_missing_arrival_never_yields_review_evidence(self):
        async def stuck(action):
            return ActionReceipt(request_id=action.request_id, verb="move", status="completed", terminal=True)

        self.body.act = stuck
        self.sequence.submit("unconfirmed_point", [{"skill": "goto", "at": [0, 81, 6]}])
        await self.sequence.task
        view = self.sequence.state()
        self.assertEqual(view["status"], "unknown")
        self.assertNotIn("arrival", view["outcomes"][0])

    async def test_validation_is_atomic(self):
        with self.assertRaisesRegex(ValueError, "Step 2"):
            self.sequence.submit("sequence_rejected", [self.steps[0], {"skill": "tunnel"}])
        self.assertEqual(self.body.calls, [])
        self.assertEqual(self.sequence.state()["status"], "idle")

    async def test_duplicate_and_restart_use_original_receipt(self):
        accepted = self.sequence.submit("sequence_success", self.steps)
        self.assertEqual(accepted["status"], "accepted")
        self.assertEqual(self.sequence.submit("sequence_success", self.steps), accepted)
        with self.assertRaisesRegex(ValueError, "sequence_request_id_conflict"):
            self.sequence.submit("sequence_success", [self.steps[0]])
        self.assertEqual(self.sequence.submit("sequence_competing", self.steps)["reason"],
                         "body_busy_query_active_sequence")
        await self.sequence.task
        receipt = self.sequence.state()
        self.assertEqual(receipt["steps_completed"], 2)
        self.assertEqual(receipt, self.controller().state("sequence_success"))
        self.assertEqual(len(self.body.calls), 2)

    async def test_unknown_stops_tail_and_cannot_be_replayed_by_renaming(self):
        self.body.outcome = "unknown"
        self.sequence.submit("sequence_unknown", self.steps)
        await self.sequence.task
        reopened = self.controller()
        self.assertEqual(reopened.state()["status"], "unknown")
        reply = reopened.submit("sequence_renamed", self.steps)
        self.assertEqual(reply["request_id"], "sequence_unknown")
        self.assertEqual(reply["reason"], "same_sequence_has_unconfirmed_outcome")
        self.assertEqual(len(self.body.calls), 1)

    async def test_different_sequence_does_not_hide_pending_original(self):
        self.body.outcome = "unknown"
        self.sequence.submit("sequence_unknown", self.steps)
        await self.sequence.task
        self.body.outcome = "completed"
        other = [{"skill": "equip", "item": "stone_pickaxe"}]
        self.sequence.submit("sequence_other", other)
        await self.sequence.task
        reopened = self.controller()
        reply = reopened.submit("sequence_duplicate", self.steps)
        self.assertEqual(reply["request_id"], "sequence_unknown")
        self.assertEqual(reply["reason"], "same_sequence_has_unconfirmed_outcome")
        self.assertEqual(len(self.body.calls), 2)
        await reopened.read_back("sequence_unknown")
        self.assertEqual(reopened.state("sequence_unknown")["status"], "failed")
        self.assertEqual(reopened.submit("sequence_new", self.steps)["status"], "accepted")
        await reopened.task
        self.assertEqual(len(self.body.calls), 4)

    async def test_stop_preserves_original_pending_step(self):
        self.body.outcome = "wait"
        self.sequence.submit("sequence_stopped", self.steps)
        await asyncio.sleep(0)
        await self.sequence.stop()
        state = self.sequence.state("sequence_stopped")
        self.assertEqual(state["status"], "unknown")
        self.assertEqual(state["outcomes"][0]["request_id"], self.body.calls[0].request_id)
        self.assertEqual(len(self.body.calls), 1)

    async def test_partial_write_is_not_repeated_in_next_turn(self):
        action = self.sequence.submit("sequence_transfer", self.steps)
        self.assertEqual(action["status"], "accepted")
        await self.sequence.task
        self.sequence.save("sequence_transfer", "failed", 1, [])
        reply = self.controller().submit("sequence_new_id", self.steps)
        self.assertEqual(reply["request_id"], "sequence_transfer")
        self.assertEqual(reply["reason"], "same_sequence_already_changed_world_resume_only_remaining_steps")
        self.assertEqual(len(self.body.calls), 2)

    def test_transfer_requires_matching_chest_and_inventory_delta(self):
        step = compile_step({"skill": "take", "at": [1, 2, 3], "item": "coal", "count": 3}, "transfer_qa")
        different = PortResult("completed", "stdout:\nQD_SKILL_TRANSFER 3 3 2")
        self.assertEqual(measured_activity(step, different).status, "unknown")
        partial = PortResult("completed", "stdout:\nQD_SKILL_TRANSFER 2 2 2")
        observed = measured_activity(step, partial)
        self.assertEqual(observed.status, "failed")
        self.assertEqual(observed.data["moved"], 2)

    def test_nearby_transfer_records_exact_containers_and_stops_on_unknown(self):
        action = compile_step({"skill": "take", "item": "coal", "count": 3}, "nearby_transfer")
        self.assertNotIn("x", action.args)
        samples = "QD_SKILL_TRANSFER_AT 1 2 3 2\nQD_SKILL_TRANSFER_AT 4 2 3 1"
        receipt = measured_activity(action, PortResult("completed", f"stdout:\n{samples}\nQD_SKILL_TRANSFER 3 3 3"))
        self.assertEqual(receipt.status, "completed")
        self.assertEqual(receipt.data["containers"], [{"at": [1, 2, 3], "moved": 2}, {"at": [4, 2, 3], "moved": 1}])
        unknown = measured_activity(action, PortResult("completed", f"stdout:\n{samples}\nQD_SKILL_TRANSFER_UNVERIFIED"))
        self.assertEqual(unknown.status, "unknown")
        self.assertTrue(unknown.data["effectsPossible"])
        forged_total = measured_activity(action, PortResult("completed", "stdout:\nQD_SKILL_TRANSFER 3 3 3"))
        self.assertEqual(forged_total.status, "unknown")

    def test_explicit_transfer_cannot_confirm_a_different_chest(self):
        action = compile_step({"skill": "stow", "at": [1, 2, 3], "item": "coal", "count": 3}, "explicit_transfer")
        raw = PortResult("completed", "stdout:\nQD_SKILL_TRANSFER_AT 4 2 3 3\nQD_SKILL_TRANSFER 3 3 3")
        self.assertEqual(measured_activity(action, raw).status, "unknown")

    def test_merchant_preview_only_reports_complete_native_offers(self):
        action = compile_step({"skill": "use", "target": "villager"}, "merchant_preview")
        self.assertEqual(action.args, {"method": "trade", "arguments": {"operation": "preview", "target": "villager"}})
        lines = ("stdout:\nQD_TRADE_PREVIEW villager@abc123 1\n"
                 "QD_TRADE_OFFER 1 0 12 0 minecraft:bread 6 minecraft:emerald 1\nQD_TOOLKIT_OK read offers")
        raw = PortResult("completed", lines)
        receipt = measured_extended(raw, "trade")
        self.assertEqual(receipt.status, "completed")
        self.assertEqual(receipt.data["offers"][0]["costs"], [{"itemId": "minecraft:emerald", "count": 1}])
        self.assertFalse(receipt.data["effectsApplied"])
        self.assertEqual(measured_extended(PortResult("completed", lines.replace("abc123 1", "abc123 2")), "trade").status, "unknown")
        with self.assertRaises(ValueError):
            compile_step({"skill": "use", "target": "villager", "index": 1}, "merchant_purchase")

    def test_bounded_mining_and_build_forms(self):
        with self.assertRaisesRegex(ValueError, "1..4"):
            compile_step({"skill": "collect", "block": "coal_ore", "count": 5}, "collect_qa")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            compile_step({"skill": "build", "material": "cobblestone", "anchors": [[0, 1, 2], [1, 1, 2]]}, "build_qa")

    async def test_late_failed_walk_is_reconciled_on_original_id_without_replaying_tail(self):
        self.body.outcome = "unknown"
        submitted = self.sequence.submit("late_native_walk", self.steps)
        await self.sequence.task
        request_id = submitted["request_id"]
        child = self.sequence.state(request_id)["outcomes"][0]["request_id"]
        status = await self.controller().read_back(request_id)
        self.assertEqual(self.body.queried, child)
        self.assertEqual(status["status"], "failed")
        self.assertEqual(status["outcomes"][0]["text"], "no_path")
        self.assertEqual(len(self.body.calls), 1)
        self.assertEqual(status["steps_completed"], 0)

    async def test_duplicate_submission_reads_recorded_child_failure_without_dispatch(self):
        self.body.outcome = "unknown"
        self.sequence.submit("late_original", self.steps)
        await self.sequence.task
        child = self.body.calls[0]
        self.journal.settle("synthetic-qa", ActionReceipt(
            request_id=child.request_id, verb=child.verb, status="rejected",
            terminal=True, text="no_path"))

        reopened = self.controller()
        receipt = await reopened.submit_with_read_back("late_proposed_retry", self.steps)
        self.assertEqual(receipt["request_id"], "late_original")
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual(receipt["outcomes"][0]["text"], "no_path")
        self.assertEqual(receipt["steps_completed"], 0)
        self.assertTrue(receipt["terminal"])
        self.assertFalse(hasattr(self.body, "queried"))
        self.assertIsNone(self.journal.action("synthetic-qa", "late_proposed_retry"))
        self.assertEqual(len(self.body.calls), 1)

    async def test_original_result_uses_terminal_journal_while_body_is_offline(self):
        self.body.outcome = "unknown"
        self.sequence.submit("offline_original", self.steps)
        await self.sequence.task
        child = self.body.calls[0]
        self.journal.settle("synthetic-qa", ActionReceipt(
            request_id=child.request_id, verb=child.verb, status="rejected",
            terminal=True, text="no_path"))
        self.sequence.control.state = lambda: "offline"

        receipt = await self.sequence.read_back("offline_original")
        self.assertEqual(receipt["status"], "failed")
        self.assertFalse(hasattr(self.body, "queried"))
        self.assertEqual(len(self.body.calls), 1)

    async def test_recorded_late_move_requires_arrival_and_never_runs_remaining_steps(self):
        self.body.outcome = "unknown"
        steps = [{"skill": "goto", "at": [7, 81, 1]}, self.steps[1]]
        self.sequence.submit("late_move", steps)
        await self.sequence.task
        child = self.body.calls[0]
        self.journal.settle("synthetic-qa", ActionReceipt(
            request_id=child.request_id, verb=child.verb, status="completed", terminal=True))

        first = await self.sequence.read_back("late_move")
        self.assertEqual(first["status"], "unknown")
        self.body.position = child.args
        after_arrival = await self.sequence.read_back("late_move")
        self.assertEqual(after_arrival["status"], "failed")
        self.assertEqual(after_arrival["reason"], "original_step_finished_remaining_steps_not_run")
        self.assertEqual(after_arrival["steps_completed"], 1)
        self.assertEqual(after_arrival["outcomes"][0]["status"], "completed")
        self.assertEqual(len(self.body.calls), 1)

    async def test_single_goto_late_no_path_fences_same_place_and_reopens_after_move(self):
        self.body.outcome = "unknown"
        steps = [{"skill": "goto", "at": [7, 81, 1]}]
        await self.sequence.submit_with_read_back("original_blocked_walk", steps)
        await self.sequence.task
        child = self.body.calls[0]
        self.journal.settle("synthetic-qa", ActionReceipt(
            request_id=child.request_id, verb=child.verb, status="rejected",
            terminal=True, text="numen_hosted.move.walk: no_path"))

        reopened = self.controller()
        reconciled = await reopened.submit_with_read_back("first_retry", steps)
        self.assertEqual((reconciled["request_id"], reconciled["status"]),
                         ("original_blocked_walk", "failed"))
        receipt = await self.controller().submit_with_read_back("repeated_retry", steps)
        self.assertEqual((receipt["request_id"], receipt["reason"]),
                         ("original_blocked_walk", "same_goto_no_path_from_current_block"))
        self.assertEqual(len(self.body.calls), 1)
        self.assertIsNone(self.journal.action("synthetic-qa", "repeated_retry"))

        self.body.position = {"x": 3, "y": 81, "z": 0}
        self.body.outcome = "completed"
        accepted = await reopened.submit_with_read_back("changed_origin", steps)
        self.assertEqual(accepted["status"], "accepted")
        await reopened.task
        self.assertEqual(reopened.state("changed_origin")["status"], "completed")
        self.assertEqual(len(self.body.calls), 2)

    async def test_initial_terminal_no_path_fences_same_place_without_reconciliation(self):
        self.body.outcome = "rejected"
        self.body.text = "numen_hosted.move.walk: no_path"
        steps = [{"skill": "goto", "at": [7, 81, 1]}]
        await self.sequence.submit_with_read_back("directly_rejected", steps)
        await self.sequence.task

        receipt = await self.controller().submit_with_read_back("unchanged_origin", steps)
        self.assertEqual((receipt["request_id"], receipt["reason"]),
                         ("directly_rejected", "same_goto_no_path_from_current_block"))
        self.assertEqual(len(self.body.calls), 1)

    async def test_finished_walk_budget_fences_only_the_original_scene(self):
        self.body.position = {"x": -502, "y": 67, "z": -442}
        self.body.outcome = "failed"
        self.body.text = WALK_BUDGET
        steps = [{"skill": "goto", "at": [-441, 67, -393], "radius": 2}]
        await self.sequence.submit_with_read_back("first_walk", steps)
        await self.sequence.task
        retried = await self.controller().submit_with_read_back("same_place", steps)
        self.assertEqual((retried["request_id"], retried["reason"]),
                         ("first_walk", "same_goto_no_path_from_current_block"))
        self.assertEqual(len(self.body.calls), 1)
        self.body.snapshot = AsyncMock(return_value=BodySnapshot(
            life_state="alive", dimension="minecraft:aincrad", position=self.body.position))
        reopened = self.controller()
        admitted = await reopened.submit_with_read_back("different_world", steps)
        self.assertEqual(admitted["status"], "accepted")
        await reopened.task
        self.assertEqual(len(self.body.calls), 2)

    async def test_late_walk_budget_preserves_the_resolved_target_and_original_feet(self):
        self.body.position = {"x": -453, "y": 72, "z": -415}
        self.body.outcome = "unknown"
        steps = [{"skill": "goto", "at": ["~", "~", "~15"], "radius": 2}]
        await self.sequence.submit_with_read_back("second_walk", steps)
        await self.sequence.task
        self.assertNotIn("no_path_scene", self.sequence.state()["outcomes"][0])
        self.journal.settle("synthetic-qa", ActionReceipt(
            request_id=self.body.calls[0].request_id, verb="move", status="failed", terminal=True,
            text="blocked: got within 58.7 blocks of -453,72,-400 (now on the ground at y=107). "
                 "found no path to target (from -452, 107, -447 toward -453, 72, -400, about 59 blocks away; "
                 "the search used up its budget before finding one, so this is not proof there is none; "
                 "nearest to the target, stepping up at -588,57,-407 (water) was ruled out: changing it is refused; "
                 "going to a nearer place in that direction first gets further)."))
        self.body.position = {"x": -452, "y": 107, "z": -447}
        receipt = await self.controller().read_back("second_walk")
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual(receipt["outcomes"][0]["no_path_scene"],
                         {"dimension": "minecraft:overworld", "block": [-453, 72, -415]})
        self.assertEqual(len(self.body.calls), 1)

    def test_walk_budget_requires_correlated_native_terminal_and_exact_destination(self):
        action = compile_step({"skill": "goto", "at": [-441, 67, -393]}, "step")
        receipt = ActionReceipt(request_id="step", verb="move", status="failed", terminal=True, text=WALK_BUDGET)
        self.assertTrue(is_no_path(action, receipt))
        for change in ({"verb": "command"}, {"request_id": "other"}, {"status": "completed"},
                       {"data": {"originalRequestId": "other"}}, {"data": {"targetReached": True}},
                       {"status": "accepted", "terminal": False}, {"status": "unknown", "terminal": False},
                       {"text": "stdout:\n" + WALK_BUDGET}, {"text": "chat: no_path"},
                       {"text": WALK_BUDGET.replace("of -441", "of -442")},
                       {"text": WALK_BUDGET.replace("toward -441", "toward -442")},
                       {"text": WALK_BUDGET.replace("the search used up its budget", "the area is unloaded")}):
            with self.subTest(change=change):
                self.assertFalse(is_no_path(action, receipt.model_copy(update=change)))
        for code in ("no_path", "numen_hosted.move.walk: no_path",
                     "The script stopped at line 1 after 2 calls: numen_hosted.move.walk_only: no_path — blocked"):
            self.assertTrue(is_no_path(action, receipt.model_copy(update={"text": code, "status": "rejected"})))

    async def test_late_no_path_uses_original_block_after_body_has_moved(self):
        self.body.outcome = "unknown"
        steps = [{"skill": "goto", "at": [7, 81, 1]}]
        await self.sequence.submit_with_read_back("original_origin", steps)
        await self.sequence.task
        child = self.body.calls[0]
        self.journal.settle("synthetic-qa", ActionReceipt(
            request_id=child.request_id, verb=child.verb, status="rejected",
            terminal=True, text="numen_hosted.move.walk: no_path"))

        self.body.position = {"x": 3, "y": 81, "z": 0}
        reopened = self.controller()
        receipt = await reopened.read_back("original_origin")
        self.assertEqual(receipt["outcomes"][0]["no_path_scene"]["block"], [0, 81, 0])
        self.body.outcome = "completed"
        accepted = await reopened.submit_with_read_back("new_origin_before_result", steps)
        self.assertEqual(accepted["status"], "accepted")
        await reopened.task
        self.assertEqual(reopened.state("new_origin_before_result")["status"], "completed")
        self.assertEqual(len(self.body.calls), 2)

    async def test_legacy_no_path_reconciles_without_inventing_origin(self):
        self.body.outcome = "unknown"
        steps = [{"skill": "goto", "at": [7, 81, 1]}]
        await self.sequence.submit_with_read_back("legacy_origin", steps)
        await self.sequence.task
        outcome = self.sequence.state("legacy_origin")["outcomes"][0]
        outcome.pop("origin_scene")
        self.sequence.save("legacy_origin", "unknown", 0, [outcome])
        child = self.body.calls[0]
        self.journal.settle("synthetic-qa", ActionReceipt(
            request_id=child.request_id, verb=child.verb, status="rejected",
            terminal=True, text="numen_hosted.move.walk: no_path"))

        self.body.position = {"x": 3, "y": 81, "z": 0}
        receipt = await self.controller().read_back("legacy_origin")
        self.assertEqual(receipt["status"], "failed")
        self.assertNotIn("no_path_scene", receipt["outcomes"][0])
        self.assertEqual(len(self.body.calls), 1)

    async def test_gate_is_rechecked_after_waiting_for_current_scene(self):
        self.body.outcome = "rejected"
        self.body.text = "numen_hosted.move.walk: no_path"
        steps = [{"skill": "goto", "at": [7, 81, 1]}]
        await self.sequence.submit_with_read_back("blocked_before_wait", steps)
        await self.sequence.task

        self.body.position = {"x": 3, "y": 81, "z": 0}
        waiting = asyncio.Event()
        resume = asyncio.Event()
        observe = self.body.snapshot
        in_flight = False

        async def observe_after_wait():
            waiting.set()
            await resume.wait()
            return await observe()

        self.body.snapshot = observe_after_wait
        reopened = self.controller()
        submitting = asyncio.create_task(reopened.submit_with_read_back(
            "became_busy", steps, can_submit=lambda: not in_flight))
        await asyncio.wait_for(waiting.wait(), 1)
        in_flight = True
        resume.set()
        receipt = await submitting
        self.assertEqual(receipt, {"request_id": "became_busy", "status": "rejected", "reason": "body_busy"})
        self.assertIsNone(self.journal.action("synthetic-qa", "became_busy"))
        self.assertEqual(len(self.body.calls), 1)

    def test_extended_input_validation_checks_times_and_workstation_fuel(self):
        command = compile_step({"skill":"use","at":[1,2,3],"times":2},"extend_skill")
        self.assertEqual(command.name, EXTENDED)
        self.assertEqual(command.args["arguments"]["times"],2)
        with self.assertRaisesRegex(ValueError, "blaze_powder"):
            compile_step({"skill":"brew","at":[1,2,3],"input":"nether_wart","fuel":"coal",
                          "bottle":"potion","count":1}, "brew_input")
        prep = compile_step({"skill":"smelt","at":[1,2,3],"input":"raw_iron","fuel":"coal","count":9}, "batch_input")
        self.assertEqual(prep.args["arguments"]["fuel_count"], 2)
        with self.assertRaises(ValueError):
            compile_step({"skill":"attack","target":"zombie","mode":"ranged"}, "native_attack")

    def test_extended_result_requires_its_own_effect_marker(self):
        self.assertEqual(measured_extended(PortResult("completed","ok · 2 calls")).status,"unknown")
        applied = measured_extended(PortResult("completed","stdout:\nQD_TOOLKIT_PARTIAL six cells placed"))
        self.assertTrue(applied.data["effectsPossible"])
        self.assertEqual(applied.status, "failed")
        self.assertEqual(measured_extended(
            PortResult("completed","stdout:\nQD_TOOLKIT_OK verified\nQD_TOOLKIT_OK duplicate")).status,"unknown")

    def test_blueprint_and_manual_crafting_preserve_exact_inputs(self):
        blueprint = compile_step({"skill":"build","blueprint":"yard","at":[1,2,3],
                                  "resolvedCells":[[1,2,3],[2,2,3]],
                                  "cellMaterials":["stone","oak_planks"]}, "blueprint_qa")
        self.assertEqual([cell["material"] for cell in blueprint.args["arguments"]["cells"]],
                         ["minecraft:stone","minecraft:oak_planks"])
        with self.assertRaises(ValueError):
            compile_step({"skill":"build","blueprint":"yard","resolvedCells":[[1,2,3]],
                          "cellMaterials":["stone"],"confirm":True,"skipConflicts":True}, "blueprint_invalid")
        craft = compile_step({"skill":"craft","grid":[["coal",None],["stick"]],"count":4}, "grid_qa")
        self.assertEqual(craft.args["arguments"]["grid"], [["minecraft:coal",False],["minecraft:stick"]])

    def test_existing_table_option_flows_through_exact_recipe_contract(self):
        action = compile_step({"skill": "craft", "item": "minecraft:paper", "count": 3,
                               "useNearbyTable": True}, "paper_qa")
        self.assertTrue(action.args["useNearbyTable"])
        recipe, count = _craft_parameters(action.args)
        self.assertIn('["use_nearby_table"]=true', _craft_code(recipe, count, use_nearby_table=True))
        self.assertIn('["use_nearby_table"]=false', _craft_code(recipe, count))
        with self.assertRaises(ArgumentError):
            _craft_parameters({"recipeId": recipe, "count": count, "useNearbyTable": "true"})
        with self.assertRaises(ValueError):
            compile_step({"skill": "craft", "grid": [["coal"]], "useNearbyTable": True}, "grid_qa")
        catalogue = json.loads((Path(__file__).resolve().parents[1] / "describe.json").read_text(encoding="utf-8"))
        tools = {row["name"]: row["parameters"]["properties"] for row in catalogue["tools"]}
        self.assertEqual(tools["numen_craft"]["useNearbyTable"]["type"], "boolean")
        self.assertEqual(tools["numen_do"]["steps"]["items"]["properties"]["useNearbyTable"]["type"], "boolean")

    def test_craft_missing_prerequisite_is_diagnostic_only(self):
        import json
        for recipe, ingredient, variant in (("stick", "planks", "(any)"), ("stone_sword", "stick", "")):
            text = (f"The script stopped at line 63 after 3 calls: numen_hosted.inv.craft: no_material — "
                    f"not enough materials for {recipe} — missing: 2x {ingredient}{variant} (have 0)\nstderr:\n...")
            data = {"state":"blocked", "id":"t4", "message":json.dumps({"success": False, "message": text})}
            source = PortResult("rejected", text, data, "t4")
            out = _craft_receipt(source, "minecraft:" + recipe, 4)
            self.assertEqual(out.data["shortage"], dict(ingredient=ingredient, anyVariant=bool(variant), needed=2, available=0))
            self.assertEqual((out.status, out.data["reason"], out.execution_id), ("rejected", "no_material", "t4"))
            self.assertNotIn("crafted", out.data)
            self.assertEqual(out.data["message"], data["message"])
            self.assertEqual(source.data, data)

    def test_craft_unverified_or_other_error_never_yields_shortage(self):
        import json
        text = ("The script stopped at line 63 after 3 calls: numen_hosted.inv.craft: no_material — "
                "not enough materials for stick — missing: 2x planks(any) (have 0)")
        data = {"state":"blocked", "message":json.dumps({"success": False, "message": text})}
        original = PortResult("rejected", text, data)
        for result, item in [(original, "mod:stick"), (original, "minecraft:stone_sword"),
                             (PortResult("unknown", text, data), "minecraft:stick"),
                             (PortResult("rejected", text+"!", data), "minecraft:stick"),
                             (PortResult("rejected", text, {}), "minecraft:stick")]:
            self.assertIs(_craft_receipt(result, item, 1), result)

    def test_craft_receipt_keeps_original_output_despite_failed_cleanup(self):
        denied = _craft_receipt(PortResult("completed", "stdout:\nQD_CRAFT_REJECT crafting_table_not_reachable"),
                                "minecraft:paper", 3)
        self.assertEqual(denied.status, "rejected")
        self.assertEqual(denied.data["reason"], "crafting_table_not_reachable")
        confirmed = _craft_receipt(PortResult("completed", "stdout:\nQD_CRAFT_NOTE table_cleanup_unconfirmed\n"
                                              "QD_CRAFT minecraft:paper 3 3 3 0"), "minecraft:paper", 3)
        self.assertEqual(confirmed.status, "completed")
        self.assertEqual(confirmed.data["crafted"], 3)
        self.assertTrue(confirmed.data["tableCleanupUnconfirmed"])

    def test_toolkit_bundle_matches_manifest_and_rejects_path_inputs(self):
        self.assertIn("walk", METHODS)
        for method in METHODS:
            self.assertIn("return function(n, args)", method_source(method))
        script = program("transfer", {"item": "minecraft:coal", "at": {"x": 4,"y": 80,"z": 1},
                                      "count": 2, "operation": "take"})
        self.assertIn('["operation"]="take"', script)
        self.assertIn('["item"]="minecraft:coal"', script)
        with self.assertRaisesRegex(ValueError, "not_registered"):
            program("../outside", {})
        with self.assertRaisesRegex(ValueError, "invalid_lua_toolkit_argument"):
            program("transfer", {"{lua}": "an invalid key"})
