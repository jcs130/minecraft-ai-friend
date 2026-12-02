from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import ActionReceipt, BodyAction
from goal_attempts import GoalAttempts, command_goal


class GoalAttemptTest(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / "actions.sqlite3"
        self.journal = ActionJournal(self.path)
        self.addCleanup(self.journal.close)
        self.now = 1000.0
        self.guard = GoalAttempts(self.journal, "test-body", clock=lambda: self.now)

    def dispatch(self, command, request_id):
        action = BodyAction(verb="command", args={"line": command}, request_id=request_id)
        self.journal.begin("test-body", action)
        key, _ = command_goal(command)
        self.guard.remember(key, request_id)

    def settle(self, request_id, status, *, terminal):
        receipt = ActionReceipt(request_id=request_id, verb="command", status=status, terminal=terminal)
        self.journal.settle("test-body", receipt)

    def test_unknown_returned_under_new_id_after_another_goal_and_restart(self):
        self.dispatch("/mycli cast food", "food_original")
        self.settle("food_original", "unknown", terminal=False)
        self.dispatch("/mycli cast selfheal", "heal_original")
        self.settle("heal_original", "completed", terminal=True)
        reopened = ActionJournal(self.path)
        self.addCleanup(reopened.close)
        retry = GoalAttempts(reopened, "test-body", clock=lambda: self.now)
        self.now += 7200
        duplicate = retry.duplicate(*command_goal("mycli   cast food --json"))
        self.assertEqual((duplicate[0], duplicate[1].status, duplicate[2]),
                         ("food_original", "unknown", "same_goal_has_unconfirmed_outcome"))
        self.assertIsNone(retry.duplicate(*command_goal("/mycli cast selfheal")))
        self.assertIsNone(GoalAttempts(reopened, "other-body").duplicate(*command_goal("/mycli cast food")))

    def test_pending_dungeon_attempt_is_kept_until_original_receipt_settles(self):
        self.dispatch("/mycli dungeon start aincrad_01", "dungeon_original")
        gate = command_goal("/mycli dungeon start aincrad_01")
        self.assertEqual(self.guard.duplicate(*gate)[0], "dungeon_original")
        self.settle("dungeon_original", "accepted", terminal=False)
        self.assertEqual(self.guard.duplicate(*gate)[1].status, "accepted")
        self.assertIsNone(self.guard.duplicate(*command_goal("/mycli dungeon start undead_crypt")))
        self.settle("dungeon_original", "rejected", terminal=True)
        self.assertIsNone(self.guard.duplicate(*gate))
        self.assertIsNone(command_goal("/mycli goto village"))
        self.assertIsNone(command_goal("/mycli teleport village"))

    def test_exam_cooldown_preserves_status_reads_and_other_exam(self):
        exam = "/mycli guild exam start inventory_basic"
        self.dispatch(exam, "exam_original")
        self.settle("exam_original", "completed", terminal=True)
        self.now += 20
        original, receipt, reason, delay = self.guard.duplicate(*command_goal(exam + " --json"))
        self.assertEqual((original, receipt.status, reason, delay),
                         ("exam_original", "completed", "same_goal_recently_attempted", 100_000))
        self.assertIsNone(command_goal("/mycli guild exam status"))
        self.assertIsNone(command_goal(exam + " --help"))
        self.assertIsNone(self.guard.duplicate(*command_goal("/mycli guild exam start shelter_basic")))
        self.now += 100
        self.assertIsNone(self.guard.duplicate(*command_goal(exam)))

    def test_dungeon_accepts_distinct_run_options_and_respects_explicit_confirmation(self):
        default = command_goal("/mycli dungeon start aincrad_01")
        self.assertEqual(default, command_goal("/mycli dungeon start aincrad_01 --json"))
        self.assertNotEqual(default, command_goal("/mycli dungeon start aincrad_01 normal"))
        self.assertNotEqual(default, command_goal("/mycli dungeon start aincrad_01 adventure"))
        self.assertNotEqual(default, command_goal("/mycli dungeon start aincrad_01 normal confirm"))
        self.assertNotEqual(command_goal("/mycli dungeon choose run-id.0.scout"),
                            command_goal("/mycli dungeon choose other-run-id.0.scout"))

    def test_upgrade_keeps_existing_unknown_command_result_without_replaying(self):
        command = "/mycli cast food"
        action = BodyAction(verb="command", args={"line": command}, request_id="existing_unknown")
        self.journal.begin("test-body", action)
        self.settle(action.request_id, "unknown", terminal=False)
        gate = command_goal(command)
        duplicate = self.guard.duplicate(*gate, legacy_command=command)
        self.assertEqual((duplicate[0], duplicate[1].status), ("existing_unknown", "unknown"))
        self.settle(action.request_id, "completed", terminal=True)
        self.assertIsNone(self.guard.duplicate(*gate, legacy_command=command))
