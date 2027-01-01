from pathlib import Path
import json
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from agent_mc_harness.journal import ActionJournal
from progression_gate import ProgressGate, inspect_progress, progression_intent


class Readback:
    def __init__(self, *responses):
        self.responses = iter(responses)
        self.actions = []

    async def act(self, action):
        self.actions.append(action)
        tag, row = next(self.responses)
        return SimpleNamespace(status="completed", text=f"stdout:\n{tag} {json.dumps(row)}\nstderr:\n")


class GoalProgressTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.journal = ActionJournal(Path(self.temp.name) / "journal.sqlite3")
        self.addCleanup(self.journal.close)
        self.gate = ProgressGate(self.journal, "qa-body")

    def test_actual_exam_has_to_finish_before_reenrolling(self):
        state = {"state": "active", "examId": "inventory_basic", "runId": "active_run",
                 "missingPracticeProofs": ["ladder_ascent"], "nextAction": "climb a ladder"}
        self.assertEqual(self.gate.inspect("exam", "inventory_basic", state)["reason"], "original_exam_already_active")
        self.assertIsNone(progression_intent("/mycli guild exam status --json"))
        self.assertIsNone(progression_intent("/mycli guild exam start promotion 4"))

    def test_two_distinct_ended_runs_without_progress_then_new_proof(self):
        first = {"state": "interrupted", "examId": "inventory_basic", "reason": "timeout",
                 "practiceProofs": ["cli_list"], "runId": "first"}
        self.assertIsNone(self.gate.inspect("exam", "inventory_basic", first))
        self.assertIsNone(self.gate.inspect("exam", "inventory_basic", first))
        second = ProgressGate(self.journal, "qa-body")
        self.assertEqual(second.inspect("exam", "inventory_basic", {**first, "runId": "second"})["reason"],
                         "exam_repeated_without_new_proof")
        self.assertIsNone(second.inspect("exam", "inventory_basic", {**first, "runId": "third",
                                                                     "practiceProofs": ["cli_list", "ladder_ascent"]}))
        outsider = ProgressGate(self.journal, "another-body")
        self.assertIsNone(outsider.inspect("exam", "inventory_basic", first))

    async def test_site_cooldown_does_not_issue_a_write_or_create_a_new_timer(self):
        site = dict(id="crypt",schemaVersion=1,commandRoot="/mycli dungeon",activityType="site_dungeon",
                    active=False,participant=False,recipient="Test",
                    guidance=dict(state="cooldown",reason="DUNGEON_COOLDOWN",retryAfterMs=1250),
                    encounter=dict(cooldownMs=1250,reopensInMs=1250,joinable=False))
        client = Readback(("MC_SITE_DUNGEON_STATE",site))
        intent = progression_intent("/mycli dungeon start crypt")
        refused = await inspect_progress(client,self.gate,"test_try",intent)
        self.assertTrue(refused["dispatch_skipped"])
        self.assertFalse(refused["retry_allowed"])
        self.assertEqual(refused["reason"],"site_cooldown")
        self.assertEqual(refused["retry_after_ms"],1250)
        self.assertEqual([a.args["line"] for a in client.actions],["/mycli dungeon status crypt --json"])
        self.assertIsNone(self.gate.inspect("dungeon","crypt",{**site,"guidance":{"state":"available"}}))
        for k,v in (("id","another"),("recipient",None),("run","active"),("active",True),
                    ("encounter",{**site["encounter"],"reopensInMs":0}),
                    ("encounter",{**site["encounter"],"joinable":True}),
                    ("guidance",{**site["guidance"],"retryAfterMs":True})):
            self.assertIsNone(self.gate.inspect("dungeon","crypt",{**site,k:v}),k)
        paused = dict(site,active=True,run="present",paused=True,
                      guidance=dict(state="paused",reason="RETURN_TO_RUN"))
        self.assertEqual(self.gate.inspect("dungeon","crypt",paused)["reason"],"dungeon_paused")
        self.assertEqual(self.gate.inspect("dungeon","crypt",{**paused,"participant":True})["reason"],
                         "resume_original_dungeon")

    def timed_out_exam(self):
        row = {"type": "status", "schemaVersion": 1, "scope": "self", "subjectUuid": "qa-body", "state": "interrupted",
               "examId": "inventory_basic", "reason": "timeout", "runId": "second",
               "practiceProofs": ["cli_list", "door_passage"], "missingPracticeProofs": ["ladder_ascent"],
               "requirements": {"primitive": "native_lesson", "reuseTraining": True, "allProofs": True,
                                "proofs": ["cli_list", "door_passage", "ladder_ascent"]}}
        self.gate.inspect("exam", "inventory_basic", {**row, "runId": "first"})
        self.gate.inspect("exam", "inventory_basic", row)
        return row

    async def test_current_reusable_proofs_allow_fresh_attempt_after_two_timeouts(self):
        row = self.timed_out_exam()
        row["currentPracticeProofs"] = ["ladder_ascent", "door_passage", "cli_list"]
        client = Readback(("MC_GUILD_EXAM", row))
        intent = progression_intent("/mycli guild exam start inventory_basic")
        self.assertIsNone(await inspect_progress(client, self.gate, "new-start", intent))
        self.assertEqual([action.args["line"] for action in client.actions], ["/mycli guild exam status --json"])
        self.assertNotEqual(client.actions[0].request_id, "new-start")

    async def test_old_exam_snapshot_uses_original_native_traversal_evidence(self):
        row = self.timed_out_exam()
        proof = {"world": "minecraft:aincrad", "at": 1700002430900, "source": "server_observed_native_action",
                 "from": [-175, 67, 622], "to": [-174.454, 70.0224, 622.512], "ascent": 3.0224}
        practice = {"type": "practice", "schemaVersion": 1, "source": "server_observed_native_action",
                    "steps": [{"id": "door_passage", "done": True},
                              {"id": "ladder_ascent", "done": True, "evidence": proof}]}
        intent = progression_intent("/mycli guild exam start inventory_basic")
        client = Readback(("MC_GUILD_EXAM", row), ("MC_WORLD", practice))
        self.assertIsNone(await inspect_progress(client, self.gate, "retry-after-ladder", intent))
        self.assertEqual([action.args["line"] for action in client.actions],
                         ["/mycli guild exam status --json", "/mycli world practice status"])
        self.assertEqual(len({action.request_id for action in client.actions}), 2)

    async def test_no_new_proof_and_other_subject_cannot_unlock_a_start(self):
        row = self.timed_out_exam()
        intent = progression_intent("/mycli guild exam start inventory_basic")
        incomplete = Readback(("MC_GUILD_EXAM", {**row, "currentPracticeProofs": ["cli_list", "door_passage"]}))
        repeated = await inspect_progress(incomplete, self.gate, "repeat", intent)
        self.assertEqual(repeated["reason"], "exam_repeated_without_new_proof")
        self.assertEqual(repeated["request_id"], "repeat")
        foreign = Readback(("MC_GUILD_EXAM", {**row, "subjectUuid": "foreign", "currentPracticeProofs": ["ladder_ascent"]}))
        unavailable = await inspect_progress(foreign, self.gate, "foreign", intent)
        self.assertEqual(unavailable["reason"], "current_progress_unavailable")
        self.assertEqual(len(foreign.actions), 1)

    async def test_legacy_source_requires_real_measured_proof_from_this_body(self):
        row = self.timed_out_exam()
        intent = progression_intent("/mycli guild exam start inventory_basic")
        practice = {"type": "practice", "schemaVersion": 1, "source": "server_observed_native_action",
                    "subjectUuid": "qa-body", "steps": [{"id": "ladder_ascent", "done": True, "evidence": {
                        "source": "server_observed_native_action", "at": 1700002430900, "ascent": 2.9}}]}
        client = Readback(("MC_GUILD_EXAM", row), ("MC_WORLD", practice))
        rejected = await inspect_progress(client, self.gate, "short-climb", intent)
        self.assertEqual(rejected["reason"], "exam_repeated_without_new_proof")
        other = Readback(("MC_GUILD_EXAM", row), ("MC_WORLD", {**practice, "subjectUuid": "other-body"}))
        unavailable = await inspect_progress(other, self.gate, "other-body", intent)
        self.assertEqual(unavailable["reason"], "current_progress_unavailable")
        self.assertEqual(unavailable["next_safe_command"], "/mycli world practice status")

    @patch("time.time", return_value=1060)
    def test_existing_dungeon_return_priority_and_independent_destination(self, _clock):
        return_step = {"kind": "return_to_run", "runId": "a-run",
                       "command": "/mycli dungeon rejoin aincrad_01 a-run"}
        result = self.gate.inspect("dungeon", "aincrad_01", {"participant": False, "nextStep": return_step})
        self.assertEqual(result["nextStep"], return_step)
        state = {"lastOutcome": {"run": "one", "clearedRooms": 1, "endReason": "return_grace_expired",
                                 "endedAt": 1_060_000}}
        self.assertIsNone(self.gate.inspect("dungeon", "aincrad_01", state))
        second = {"lastOutcome": {**state["lastOutcome"], "run": "two"}}
        self.assertEqual(self.gate.inspect("dungeon", "aincrad_01", second)["reason"],
                         "dungeon_repeated_without_progress")
        self.assertIsNone(self.gate.inspect("dungeon", "undead_crypt", second))

    @patch("time.time", return_value=1700003493)
    def test_two_live_dungeon_terminal_reasons_at_same_room_block_repeat(self, _clock):
        first = {"id": "aincrad_01", "phase": "ended", "participant": False,
                 "lastOutcome": {"run": "10000000-0000-0000-0000-000000000001", "clearedRooms": 1,
                                 "reason": "return_grace_expired", "endedAt": 1700000568858}}
        second = {**first, "lastOutcome": {**first["lastOutcome"], "run": "10000000-0000-0000-0000-000000000002",
                                          "endedAt": 1700003492851}}
        self.assertIsNone(self.gate.inspect("dungeon", "aincrad_01", first))
        self.assertIsNone(self.gate.inspect("dungeon", "aincrad_01", first))
        self.assertEqual(self.gate.inspect("dungeon", "aincrad_01", second)["reason"],
                         "dungeon_repeated_without_progress")
        third = {**second, "lastOutcome": {**second["lastOutcome"], "run": "new-run", "clearedRooms": 2}}
        self.assertIsNone(self.gate.inspect("dungeon", "aincrad_01", third))

    def test_dungeon_failure_review_expires_without_needing_a_new_run(self):
        first = {"lastOutcome": {"run": "first", "clearedRooms": 1,
                                 "reason": "return_grace_expired", "endedAt": 1_000_000}}
        second = {"lastOutcome": {"run": "second", "clearedRooms": 1,
                                  "reason": "return_grace_expired", "endedAt": 1_060_000}}
        with patch("time.time", return_value=1060):
            self.assertIsNone(self.gate.inspect("dungeon", "aincrad_01", first))
            blocked = self.gate.inspect("dungeon", "aincrad_01", second)
            self.assertEqual(blocked["reason"], "dungeon_repeated_without_progress")
            self.assertEqual(blocked["retry_after_ms"], 300_000)
        with patch("time.time", return_value=1120):
            blocked = self.gate.inspect("dungeon", "aincrad_01", second)
            self.assertEqual(blocked["retry_after_ms"], 240_000)
        with patch("time.time", return_value=1361):
            reopened = ProgressGate(self.journal, "qa-body")
            self.assertIsNone(reopened.inspect("dungeon", "aincrad_01", second))
            # Reading the same old failure does not restart its cooldown.
            self.assertIsNone(reopened.inspect("dungeon", "aincrad_01", second))
            active = {**second, "participant": True}
            self.assertEqual(reopened.inspect("dungeon", "aincrad_01", active)["reason"],
                             "resume_original_dungeon")

    @patch("time.time", return_value=1060)
    def test_bad_dungeon_timestamps_cannot_create_permanent_denial(self, _clock):
        for stamp in (None, 0, True, "1060000", float("nan"), 2_000_000):
            with self.subTest(endedAt=stamp):
                first = {"lastOutcome": {"run": "first", "clearedRooms": 1,
                                         "reason": "time_limit", "endedAt": stamp}}
                second = {"lastOutcome": {**first["lastOutcome"], "run": "second"}}
                self.gate.inspect("dungeon", "crypt", first)
                self.assertIsNone(self.gate.inspect("dungeon", "crypt", second))
