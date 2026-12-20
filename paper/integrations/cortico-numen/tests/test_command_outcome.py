from pathlib import Path
import json
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from gameplay import command_display, gameplay_receipt
from agent_mc_harness.models import ActionReceipt, BodyAction


class CommandOutcomeTest(unittest.TestCase):
    def receipt(self, command, stdout, *, stderr=""):
        action = BodyAction(verb="command", args={"line": command}, request_id="test_command")
        raw = ActionReceipt(request_id=action.request_id, verb="command", status="completed",
                            terminal=True, text=f"ok · 1 call\nstdout:\n{stdout}" +
                            (f"\nstderr:\n{stderr}" if stderr else ""))
        return gameplay_receipt(action, raw)

    def test_public_travel_pending_does_not_report_arrival(self):
        result = self.receipt("/mycli goto guild",
                              "MC_TRAVEL target=guild status=pending reason=loading")
        self.assertEqual(result.status, "accepted")
        self.assertFalse(result.terminal)
        self.assertEqual(result.request_id, "test_command")
        self.assertEqual(result.data["next_safe_read"], "numen_status")

    def test_destination_terminal_supersedes_pending(self):
        pending = "MC_TRAVEL target=guild status=pending reason=loading"
        foreign = "MC_TRAVEL target=arena status=arrived reason=ok"
        self.assertEqual(self.receipt("/mycli goto guild", f"{pending}\n{foreign}").status, "accepted")
        self.assertEqual(self.receipt("/mycli goto guild", f"{pending}\nMC_TRAVEL target=guild status=arrived reason=ok").status,
                         "completed")
        result = self.receipt("/mycli goto guild", f"{pending}\nMC_TRAVEL target=guild status=denied reason=protected_exit")
        self.assertEqual((result.status, result.data["reason"]), ("rejected", "protected_exit"))

    def test_delivery_without_a_matching_travel_result_is_not_arrival(self):
        for line in ("sent", "MC_TRAVEL target=arena status=arrived reason=ok",
                     "MC_TRAVEL target=guild status=arrived reason=ok extra"):
            result = self.receipt("/mycli goto guild", line)
            self.assertEqual((result.status, result.terminal), ("unknown", False))
            self.assertEqual(result.data["reason"], "travel_receipt_missing")
            self.assertEqual(result.data["next_safe_read"], "numen_status")

    def test_unconfirmed_result_supersedes_pending_and_blocks_replay(self):
        result = self.receipt("/mycli goto guild", "MC_TRAVEL target=guild status=pending reason=loading\n"
                              "MC_TRAVEL target=guild status=unknown reason=travel_outcome_unconfirmed")
        self.assertEqual((result.status, result.terminal), ("unknown", False))
        self.assertEqual(result.data["reason"], "travel_outcome_unconfirmed")

    def test_standing_at_personal_landing_is_a_free_success(self):
        result = self.receipt("/mycli goto personal:camp",
                              'MC_WAYPOINT_RESULT {"schemaVersion":1,"action":"teleport","success":true,'
                              '"status":"success","reason":"already_at_destination","spentMana":0,"point":{"target":"personal:camp"}}')
        self.assertEqual((result.status, result.terminal), ("completed", True))
        self.assertEqual(result.data["receipt"]["spentMana"], 0)

    def test_personal_pending_mana_unchanged(self):
        result = self.receipt("/mycli goto personal:guild_supplies",
                              'MC_WAYPOINT_RESULT {"schemaVersion":1,"action":"teleport","success":false,'
                              '"status":"pending","reason":"loading","spentMana":0,"point":{"target":"personal:guild_supplies"}}')
        self.assertEqual((result.status, result.terminal), ("accepted", False))
        self.assertEqual(result.data["receipt"]["spentMana"], 0)

    def test_dungeon_rejections_and_pending_choice(self):
        prefix = 'MC_SITE_DUNGEON_RESULT {"schemaVersion":1,"activityType":"site_dungeon",'
        rejected = self.receipt("/mycli dungeon start aincrad_01 adventure --json", prefix +
                                '"id":"aincrad_01","action":"start","success":false,"reason":"walk_to_first_room"}')
        self.assertEqual(rejected.status, "rejected")
        legacy = self.receipt("/mycli dungeon start aincrad_01 normal",
                              "[地下城] 未到首室，或队伍已满8人。（walk_to_first_room）。")
        self.assertEqual(legacy.data["reason"], "walk_to_first_room")
        choice = self.receipt("/mycli dungeon start aincrad_01 --json", prefix +
                              '"id":"aincrad_01","action":"start","success":false,"reason":"choose_difficulty",'
                              '"requiresChoice":true,"changed":false}')
        self.assertEqual((choice.status, choice.terminal), ("rejected", True))
        self.assertTrue(choice.data["receipt"]["requiresChoice"])

    def test_exam_submit_rejection_is_not_command_success(self):
        result = self.receipt("/mycli guild exam submit",
                              'MC_GUILD_EXAM {"schemaVersion":1,"scope":"self","type":"error","ok":false,'
                              '"reason":"practice_incomplete","examId":"inventory_basic"}')
        self.assertEqual((result.status, result.data["reason"]), ("rejected", "practice_incomplete"))

    def test_guild_delivery_denial_keeps_original_and_offers_other_actions(self):
        for reason in ("public_storage_full", "public_storage_unavailable", "public_storage_full_or_unavailable"):
            record = {"schemaVersion": 1, "status": "denied", "reason": reason, "itemsDebited": False}
            result = self.receipt("/mycli guild claim", "MC_GUILD_DELIVERY " + json.dumps(record))
            self.assertEqual((result.request_id, result.status, result.terminal), ("test_command", "rejected", True))
            self.assertEqual(result.data["receipt"], record)
            self.assertIn("numen_survey", result.data["alternative_probes"])
            self.assertIn("Choose one independent next action", result.text)

    def test_guild_delivery_legacy_original_is_projected_without_redispatch(self):
        action = BodyAction(verb="command", args={"line": "/mycli guild claim"}, request_id="test_command")
        full = ("ok · 1 call\nstdout:\nMC_GUILD_DELIVERY "
                '{"schemaVersion":1,"status":"denied","reason":"public_storage_full_or_unavailable","itemsDebited":false}')
        old = ActionReceipt(request_id=action.request_id, verb="command", status="completed",
                            terminal=True, text=full, data={"id": action.request_id, "state": "partial",
                                                           "message": json.dumps({"success": True, "message": full})})
        view = command_display(action, old.model_dump(mode="json"))
        self.assertEqual((view["request_id"], view["status"], view["terminal"]), ("test_command", "rejected", True))

    def test_guild_delivery_checks_native_receipt_and_preserves_success(self):
        denial = ('MC_GUILD_DELIVERY {"schemaVersion":1,"status":"denied",'
                  '"reason":"public_storage_full","itemsDebited":false}')
        success = ('MC_GUILD_DELIVERY {"schemaVersion":1,"status":"success","category":"supplies",'
                   '"item":"minecraft:bread","amount":4,"boxes":[{"x":1,"y":2,"z":3}]}')
        result = self.receipt("/mycli guild claim", success)
        self.assertEqual((result.status, result.data["reason"]), ("completed", "delivered"))
        self.assertEqual(result.data["receipt"]["amount"], 4)
        self.assertEqual(self.receipt("/mycli guild status", denial).status, "completed")
        self.assertEqual(self.receipt("/mycli guild claim", "unconfirmed", stderr=denial).status, "completed")
        self.assertEqual(self.receipt("/mycli guild claim", denial + '\n' + success).status, "unknown")

    def test_read_queries_and_wrong_scope_are_not_rejected(self):
        fake = ('MC_GUILD_EXAM {"schemaVersion":1,"scope":"self","type":"error","ok":false,'
                '"reason":"practice_incomplete","examId":"inventory_basic"}')
        self.assertEqual(self.receipt("/mycli guild exam status", fake).status, "completed")
        self.assertEqual(self.receipt("/mycli guild exam start shelter", fake).status, "completed")
        self.assertEqual(self.receipt("/mycli guild exam submit", "No stdout outcome", stderr=fake).status, "completed")

    def test_old_journal_readback_projects_pending_without_dispatching(self):
        action = BodyAction(verb="command", args={"line": "/mycli goto guild"}, request_id="test_command")
        full = "ok · 1 call\nstdout:\nMC_TRAVEL target=guild status=pending reason=loading"
        old = ActionReceipt(request_id=action.request_id, verb="command", status="completed",
                            terminal=True, text=full, data={"id": action.request_id, "state": "partial",
                                                           "message": json.dumps({"success": True, "message": full})})
        view = command_display(action, old.model_dump(mode="json"))
        self.assertEqual((view["request_id"], view["status"], view["terminal"]), (action.request_id, "accepted", False))

    def test_trade_and_economy_rejections_are_not_command_success(self):
        broke = self.receipt("/mycli trade shop buy food",
                             "[insufficient_balance] 金币不足（余额 0.0），未购买。完成冒险任务或回收多余装备赚金币：/mycli trade recycle list")
        self.assertEqual((broke.status, broke.terminal, broke.data["reason"]),
                         ("rejected", True, "insufficient_balance"))
        self.assertEqual(broke.data["next_safe_command"], "/mycli trade recycle list")

        bad = self.receipt("/mycli trade shop buy map",
                           "[invalid_offer_or_quantity] 商品ID或份数不正确；未购买。")
        self.assertEqual((bad.status, bad.terminal, bad.data["reason"]),
                         ("rejected", True, "invalid_offer_or_quantity"))
        self.assertEqual(bad.data["next_safe_command"], "/mycli trade shop list")

        denied = self.receipt("/mycli trade buy bread 1",
                              'MC_TRADE {"schemaVersion":1,"status":"denied","reason":"usage"}')
        self.assertEqual((denied.status, denied.data["reason"]), ("rejected", "usage"))

        denied_schema = self.receipt("/mycli trade buy 0ca8e5d5-7ec0-48d6-94fc-5ec19c72e044 1",
                                     'MC_TRADE {"status":"denied","reason":"usage","nextStep":"x","schema":1,"type":"result"}')
        self.assertEqual((denied_schema.status, denied_schema.terminal, denied_schema.data["reason"]),
                         ("rejected", True, "usage"))

        empty = self.receipt("/mycli trade buy nonexistent 1",
                             'MC_TRADE {"total":0,"page":1,"pages":1,"offers":[],"schema":1,"type":"offers"}')
        self.assertEqual((empty.status, empty.terminal, empty.data["reason"]),
                         ("completed", True, "trade_empty_query"))
