from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from agent_mc_harness.body.numen import PortResult
from extended_skills import extended_action
from toolkit import method_source
from trade_view import measured_trade, validate_trade


class TradeToolTest(unittest.TestCase):
    def test_toolkit_integrity_and_validation(self):
        self.assertIn("QD_TRADE_DONE", method_source("trade"))
        self.assertIn("clean:lower()", method_source("interaction"))
        validate_trade({"operation": "preview"})
        validate_trade({"operation": "preview", "target": "村庄补给商"})
        validate_trade({"operation": "buy", "offer": 1, "count": 2, "target": "villager@1a2b"})
        with self.assertRaises(ValueError):
            validate_trade({"operation": "buy", "offer": 0})
        with self.assertRaises(ValueError):
            validate_trade({"operation": "buy", "offer": 1, "count": 5})
        with self.assertRaises(ValueError):
            validate_trade({"operation": "preview", "offer": 1})

    def test_timeout_before_opening_a_menu_still_requires_a_hand_check(self):
        raw = PortResult("completed", "stderr:\nuse.entity: timeout\nstdout:\n"
                         "QD_TOOLKIT_BLOCKED The selected trader did not open a trade menu.")
        for op in ("preview","buy"):
            result = measured_trade(raw, op, "trade_123")
            self.assertEqual(result.status, "rejected")
            self.assertTrue(result.data["effectsPossible"])
            self.assertFalse(result.data["menuOpened"])
            self.assertNotIn("tradesCompleted", result.data)

    def test_measured_trade_buy_and_preview(self):
        ok_buy = PortResult(
            status="completed",
            text="ok · 1 call\nstdout:\nQD_TRADE_DONE villager@0ca8 1 2 minecraft:bread 12\n"
                 "QD_TOOLKIT_OK Completed 2 trade(s) on offer 1 (minecraft:bread x12 gained).",
        )
        res = measured_trade(ok_buy, "buy", "cd_1")
        self.assertEqual(res.status, "completed")
        self.assertEqual(res.data["tradesCompleted"], 2)
        self.assertEqual(res.data["output"], {"itemId": "minecraft:bread", "gained": 12})

        blocked = PortResult(
            status="completed",
            text="ok · 1 call\nstdout:\nQD_TOOLKIT_BLOCKED Need minecraft:emerald x2 (carrying 0) for offer 1.",
        )
        res_blocked = measured_trade(blocked, "buy", "cd_2")
        self.assertEqual(res_blocked.status, "rejected")
        self.assertFalse(res_blocked.data["effectsPossible"])

        partial = PortResult(
            status="completed",
            text="ok · 1 call\nstdout:\nQD_TOOLKIT_PARTIAL Trade execution error: x.",
        )
        res_partial = measured_trade(partial, "buy", "cd_3")
        self.assertEqual(res_partial.status, "failed")
        self.assertTrue(res_partial.data["effectsPossible"])

    def test_use_accepts_unicode_merchant_and_rejects_edible_food(self):
        act = extended_action({"skill": "use", "target": "村庄补给商"}, "csk_1")
        self.assertEqual(act.args["arguments"]["target"], "村庄补给商")
        with self.assertRaisesRegex(ValueError, "Consumable food"):
            extended_action({"skill": "use", "item": "minecraft:bread"}, "csk_2")
        with self.assertRaisesRegex(ValueError, "Consumable food"):
            extended_action({"skill": "use", "item": "minecraft:golden_apple"}, "csk_3")
