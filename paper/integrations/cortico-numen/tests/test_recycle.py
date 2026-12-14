"""ArenaEconomy and EconomyPresentation outcomes at the Numen command boundary."""
import json
import unittest

import test_team_travel as harness
from gameplay import command_display, gameplay_receipt
from goal_attempts import GoalAttempts, command_goal

ROOT = "/mycli trade recycle "
QUOTE = ROOT + "quote bag 13"
ID = "49b35a35-cbdd-42df-9518-5e165df0c662"
SELL = ROOT + "sell " + ID
PROTECTED = "[not_recyclable_or_protected] 这件装备受保护或不在回收范围；当前手持、穿戴、绑定和特殊装备不能卖。"
EMPTY = "【装备回收】第1/1页，共0项；手持、穿戴、绑定和特殊装备保留，材料可远程存箱。"
OFFER = ("【回收报价】铁头盔 ×1，可得 2 金币；尚未卖出，5分钟有效；不同槽位报价互不覆盖。"
         f"确认：/mycli trade recycle sell {ID}；取消无需操作。")
LISTED = "bag 槽13 · 铁头盔 ×1；单价 2金币。报价：/mycli trade recycle quote bag 13 1\n" + EMPTY.replace("共0", "共1")


def server(action, **extra):
    return "MC_ARENA_ECONOMY " + json.dumps({"schemaVersion": 1, "requestId": harness.TARGET,
        "action": action, "success": True, "pending": False, "reason": "ok", **extra})


class RecycleReceiptTest(unittest.TestCase):
    def check(self, line, output, status, reason, **mutate):
        action = harness.body_action(line)
        raw = harness.native(action, output, mutate.pop("echo", None)).model_copy(update=mutate)
        result = gameplay_receipt(action, raw, harness.BODY)
        self.assertEqual((result.request_id, result.status, result.terminal, result.data["reason"]),
                         (action.request_id, status, status != "unknown", reason))
        self.assertEqual(result.data["receipt"]["type"], "MC_ARENA_ECONOMY")
        self.assertEqual(command_display(action, raw.model_dump(mode="json"), harness.BODY),
                         result.model_dump(mode="json"))
        return result

    def test_real_command_rejections_and_empty_list(self):
        bad = self.check(ROOT+"sell rotten_flesh 71", "[usage_sell_quote_id] 参数不正确，未成交。",
                         "rejected", "usage_sell_quote_id")
        self.assertIn("报价 ID", bad.text)
        denied = self.check(QUOTE+" 71", PROTECTED, "rejected", "not_recyclable_or_protected")
        self.assertEqual(denied.data["receipt"]["slot"], 13)
        self.assertIn("换一个任务", denied.text)
        empty = self.check(ROOT+"list", EMPTY, "completed", "recycle_empty")
        self.assertEqual(empty.data["receipt"]["total"], 0)
        self.assertEqual(empty.data["next_safe_command"], "/mycli journal mine --json")
        self.check(ROOT+"list", EMPTY.replace("共0", "共1"), "unknown", "recycle_effect_unconfirmed")

    def test_quote_is_not_a_sale_and_price_is_preserved(self):
        result = self.check(QUOTE+" 1", OFFER, "completed", "recycle_quoted")
        self.assertEqual(result.data["receipt"]["quoteId"], ID)
        self.assertFalse(result.data["receipt"]["sold"])
        self.check(QUOTE+" 2", OFFER, "unknown", "recycle_effect_unconfirmed")
        sold = self.check(SELL, "【回收成功】铁头盔 ×1；金币 +2，余额 2.0。购买补给：/mycli trade shop list",
                          "completed", "recycle_sold")
        self.assertTrue(sold.data["receipt"]["sold"])
        self.check(SELL, "[recycle_pending] 交易结果待对账。", "unknown", "recycle_pending")
        self.check(SELL, "[item_changed] 本次未再次出售。", "rejected", "item_changed")

    def test_wrong_request_echo_or_ambiguous_output_is_not_evidence(self):
        for changed in ({"request_id": "another_request"}, {"verb": "move"}, {"echo": QUOTE+" 2"},
                        {"data": {"id": "different"}}, {"terminal": False}):
            with self.subTest(changed=changed):
                self.check(QUOTE, PROTECTED, "unknown", "recycle_effect_unconfirmed", **changed)
        for output in ("", "ok", PROTECTED+"\n"+OFFER, "unrelated\nstderr:\n"+PROTECTED):
            self.check(QUOTE, output, "unknown", "recycle_effect_unconfirmed")

    def test_arena_and_trade_structured_outcomes(self):
        offer = dict(source="bag", slot=13, quantity=1, price=2, quoteId=ID)
        result = self.check("/mycli arena recycle quote bag 13", server("quote", **offer,
                            item={"id": "minecraft:iron_helmet", "serializedItemBase64": "unused"}),
                            "completed", "recycle_quoted")
        self.assertIn("minecraft:iron_helmet", result.text)
        self.assertNotIn("serializedItemBase64", result.text)
        self.check(QUOTE+" --json", server("quote", **offer)+"\n"+PROTECTED, "unknown", "recycle_effect_unconfirmed")
        for diff in ({"slot": 14}, {"source": "chest"}, {"actorUuid": harness.OTHER}, {"pending": True},
                     {"quoteId": "not-a-quote"}, {"schemaVersion": 2}, {"requestId": None}):
            self.check(QUOTE+" --json", server("quote", **{**offer, **diff}), "unknown", "recycle_effect_unconfirmed")
        self.check(QUOTE+" --json", server("quote", success=False, reason="not_recyclable_or_protected"),
                   "rejected", "not_recyclable_or_protected")
        self.check(QUOTE+" --json", server("quote", success=False, reason="not_recyclable_or_protected",
                   slot=14, source="bag"), "unknown", "recycle_effect_unconfirmed")
        self.check(SELL+" --json", server("sell", quoteId=ID, quantity=1, earned=2), "completed", "recycle_sold")
        self.check(SELL+" --json", server("sell", quoteId=harness.OTHER, quantity=1, earned=2),
                   "unknown", "recycle_effect_unconfirmed")
        self.check(SELL+" --json", server("sell", quoteId=ID, quantity=1, earned=2, pending=True),
                   "unknown", "recycle_effect_unconfirmed")

    def test_list_summary_must_belong_to_current_page_and_batch(self):
        item = server("recycle_list", source="chest", slot=540)
        end = server("recycle_list_end", total=1, page=1, pages=1)
        actual = self.check(ROOT+"list --json", item+"\n"+end, "completed", "recycle_listed")
        self.assertEqual(actual.data["receipt"]["eligibleSlots"], ["chest:540"])
        self.check(ROOT+"list 2 --json", item+"\n"+end, "unknown", "recycle_effect_unconfirmed")
        self.check(ROOT+"list --json", item+"\n"+end.replace(harness.TARGET, harness.OTHER),
                   "unknown", "recycle_effect_unconfirmed")


class HostedRecycleTest(unittest.IsolatedAsyncioTestCase):
    setUp = harness.HostedTravelTest.setUp
    call = harness.HostedTravelTest.call

    async def test_restarts_and_quantity_changes_do_not_reprice_a_protected_slot(self):
        self.answer = PROTECTED
        first = await self.call("recycle_first", QUOTE+" 71")
        self.assertEqual(first["status"], "rejected")
        self.answer = EMPTY
        await self.call("empty_list", ROOT+"list")
        for i, different in enumerate((QUOTE, QUOTE+" 1", "/mycli arena recycle quote BAG 013 --json")):
            rid = "retry_id_"+str(i)
            blocked = await self.call(rid, different)
            self.assertEqual((blocked["status"], blocked["request_id"], blocked["previous_request_id"]),
                             ("blocked_by_safety", rid, "recycle_first"))
            self.assertEqual(blocked["data"]["reason"], "not_recyclable_or_protected")
            self.assertEqual(await self.call(rid, op="result"), blocked)
            self.assertTrue(0 < blocked["retry_after_ms"] <= 120_000)
        self.assertEqual(await self.call("recycle_first", op="result"), first)
        self.assertEqual(len(self.calls), 2)
        db = harness.hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            goal = command_goal(QUOTE)
            _, start = GoalAttempts(db, harness.BODY).original(goal[0])
            self.assertIsNone(GoalAttempts(db, harness.OTHER).duplicate(*goal))
            self.assertIsNone(GoalAttempts(db, harness.BODY, lambda: start+121).duplicate(*goal))
        finally:
            db.close()

    async def test_new_item_listing_unlocks_slot_and_other_sources_are_independent(self):
        self.answer = PROTECTED
        await self.call("bag_first", QUOTE)
        await self.call("bag_second", ROOT+"quote bag 14")
        await self.call("chest_only", ROOT+"quote chest 13")
        self.answer = LISTED
        await self.call("item_change", ROOT+"list")
        self.answer = OFFER
        result = await self.call("quote_new", QUOTE+" 1")
        self.assertEqual(result["data"]["reason"], "recycle_quoted")
        self.assertEqual((await self.call("quote_reprice", QUOTE))["status"], "completed")
        self.assertEqual(len(self.calls), 6)

    async def test_bad_quantity_is_correctable_but_unknown_sale_cannot_repeat(self):
        self.answer = "[invalid_quantity] 参数不正确，未成交。"
        await self.call("bad_count", QUOTE+" 71")
        self.answer = OFFER
        self.assertEqual((await self.call("good_count", QUOTE+" 1"))["status"], "completed")
        self.answer = ""
        self.assertEqual((await self.call("sell_lost", SELL))["status"], "unknown")
        blocked = await self.call("sell_repeat", SELL.replace("trade", "arena"))
        self.assertEqual(blocked["next_safe_args"], {"requestId": "sell_lost"})
        self.assertEqual(len(self.calls), 3)

    async def test_sale_is_single_use_and_separate_from_other_quotes(self):
        self.answer = server("sell", quoteId=ID, quantity=1, earned=2)
        original = await self.call("sell_done", SELL+" --json")
        self.assertEqual(original["status"], "completed")
        self.assertEqual(await self.call("sell_done", op="result"), original)
        blocked = await self.call("same_sale", SELL)
        self.assertEqual(blocked["previous_request_id"], "sell_done")
        self.assertFalse(blocked["retry_allowed"])
        self.answer = server("sell", quoteId=harness.OTHER, quantity=1, earned=3)
        other = await self.call("second_sale", ROOT+"sell "+harness.OTHER)
        self.assertEqual(other["status"], "completed")
        self.assertEqual(len(self.calls), 2)

    async def test_preupgrade_unknown_quote_survives_change_of_alias_and_count(self):
        db = harness.hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            db.begin(harness.BODY, harness.body_action(QUOTE+" 71", "older_quote"))
        finally:
            db.close()
        blocked = await self.call("second_id", "/mycli arena recycle quote BAG 13 1 --json")
        self.assertEqual(blocked["reason"], "same_goal_has_unconfirmed_outcome")
        self.assertEqual(blocked["previous_request_id"], "older_quote")
        self.assertFalse(self.calls)


class NativeMerchantTest(unittest.IsolatedAsyncioTestCase):
    setUp = harness.HostedTravelTest.setUp

    async def test_reconnect_retrieves_only_the_original_unconfirmed_menu(self):
        import io
        from unittest.mock import patch
        from agent_mc_harness.models import BodyAction
        from agent_mc_harness.body.numen import PortResult
        hosted = harness.hosted
        config, journal, body = hosted.load_body(self.config)
        before = BodyAction(request_id="preview_01", verb="native", name="trade", args={"operation":"preview"})
        journal.begin(harness.BODY, before)
        journal.begin(harness.OTHER, before.model_copy(update={"request_id":"other_000"}))
        sent, reads = [], []
        async def result(rid):
            reads.append(rid)
            return PortResult("completed", "stdout:\nQD_TOOLKIT_BLOCKED The selected trader did not open a trade menu.")
        class Attach(harness.Ready):
            async def run(self, *, on_attached):
                await on_attached()
        messages = [json.dumps({"op":"act","verb":"native","name":"trade","id":"new",
                                "request_id":"trying_002","args":{"operation":"buy","offer":2}})]
        async def denied(action):
            self.fail("unconfirmed menu cannot authorize a purchase")
        with (patch.object(body, "act", denied), patch.object(hosted,"load_body",return_value=(config,journal,body)),
              patch.object(hosted, "Control", harness.Ready), patch.object(hosted, "send", sent.append),
              patch.object(hosted.sys,"stdin",io.StringIO(messages[0]+"\n"))):
            await hosted.serve(self.config)
        response = next(f["result"] for f in sent if f.get("id")=="new")
        self.assertTrue(response["dispatch_skipped"])
        self.assertEqual(response["previous_request_id"], "preview_01")
        config, journal, body = hosted.load_body(self.config)
        with (patch.object(body, "act",denied), patch.object(body.port, "result",result),
              patch.object(hosted,"load_body",return_value=(config,journal,body)),
              patch.object(hosted,"Control", Attach), patch.object(hosted, "send", sent.append),
              patch.object(hosted.sys,"stdin",io.StringIO(""))):
            await hosted.serve(self.config)
        self.assertEqual(reads, ["preview_01"])
        journal = hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            original = journal.receipt(harness.BODY, "preview_01")
            self.assertEqual(original.status, "rejected")
            self.assertEqual(original.data["reason"], "merchant_menu_unavailable")
        finally:
            journal.close()
