"""Real local hosted ledgers, no game or live account required."""
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from test_dialogue_evidence import BODY, OWNER
from test_rejoin import RejoinSession
import hosted
from gameplay import gameplay_receipt
import sale_read
import spell_read
from agent_mc_harness.models import ActionReceipt, BodyAction

QUOTE = "308e9a4f-7c28-41ac-a33e-a97f27b10951"
OTHER = "072a945a-86fd-48b5-84a6-09f8fa5e3981"
COOLDOWN = "法术还需冷却 13 秒；等待结束再施放一次，重复提交不会缩短冷却。"
LOCKED = "[RPG] [skill_locked] mend 尚未满足本职/等级/学习条件；未施法、不扣魔力。下一步：/mycli skills info mend"


class PrivateResults(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.root = self.base / "recycle-receipts"
        file = self.base / "seat.json"
        file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=tmp.name)))
        _, self.journal, self.body = hosted.load_body(file)
        self.addCleanup(self.journal.close)
        self.port = self.body.port
        self.session = self.port.session = RejoinSession()
        self.addAsyncCleanup(self.body.destroy)
        await self.body.spawn()
        self.clock = time.time()
        self.attempts = hosted.GoalAttempts(self.journal, BODY, clock=lambda: self.clock)
        self.spec = self.base / "recycling-source.json"
        self.source = dict(schemaVersion=1, directory=str(self.root),
                           scopeSha256=hashlib.sha256(f"test\n{BODY}".encode()).hexdigest())
        self.spec.write_text(json.dumps(self.source))
        install = patch.object(sale_read, "__file__", str(self.base / "sale_read.py"))
        install.start()
        self.addCleanup(install.stop)

    async def record(self, line, rid, response, *, old_cast=False):
        act = BodyAction(verb="command", request_id=rid, args={"line": line})
        self.attempts.remember(hosted.slot_goal(act)[0], rid)
        self.journal.begin(BODY, act)
        self.session.raw = 'ok\nreturned: {numen_command_receipt = {command = "' + line + '", output = {}, result = 1}}'
        if response:
            self.session.raw += "\nstdout:\n" + response
        original = await self.body.act(act)
        if old_cast:
            with patch("gameplay._cast_refusal", return_value=None):
                final = gameplay_receipt(act, original, BODY)
        else:
            final = gameplay_receipt(act, original, BODY)
        self.journal.settle(BODY, final)
        return final

    async def sell(self, *, sale_id=QUOTE, source="chest", slot=84):
        answer = "【回收报价】铁剑 ×1，可得 5 金币；尚未卖出，5分钟有效；不同槽位报价互不覆盖。确认：/mycli trade recycle sell " + QUOTE + "；取消无需操作。"
        quote = await self.record(f"/mycli trade recycle quote {source} {slot} 1", "quote_test", answer)
        self.assertEqual(quote.status, "completed")
        sale = await self.record("/mycli trade recycle sell " + sale_id, "sale_test", "")
        self.assertEqual(sale.status, "unknown")
        self.session.lines.clear()
        self.metadata = dict(source=source, slot=slot - int(source == "chest"), quantity=1,
                             balanceBefore=9.0, originalStack="dGVzdA==")
        self.quest = "recycle-" + sale_id
        digest = hashlib.sha256(f"{BODY}\n{self.quest}\n1970-01-01T00:00:00Z".encode()).hexdigest()
        self.ticket = self.root / BODY / (digest + ".properties")
        self.ticket.parent.mkdir(parents=True)
        self.receipt = (f"# local\nplayer={BODY}\nquest={self.quest}\nreward.0=APPLIED\n"
                        "reward.0.definition=ESCROW\\:" +
                        json.dumps(self.metadata, separators=(",", ":")).replace(":", "\\:").replace("=", "\\=") +
                        "\nreward.1=APPLIED\nreward.1.definition=CURRENCY\\:5\n"
                        "startedAt=1970-01-01T00\\:00\\:00Z\nstate=COMPLETE\n")
        self.ticket.write_text(self.receipt)
        return sale

    def verify(self, rid=None):
        return sale_read.reconcile_sale(self.port, self.attempts, rid)

    async def test_server_confirmation_and_old_sale_lock(self):
        await self.sell()
        before = self.ticket.read_bytes()
        self.assertIsNone(self.verify("quote_test"))
        result = self.verify()
        self.assertTrue(result.terminal)
        self.assertEqual(result.status, "completed")
        self.assertEqual(result.data["receipt"]["earned"], 5)
        self.assertEqual(result.data["quoteRequestId"], "quote_test")
        self.assertEqual(result, self.journal.receipt(BODY, "sale_test"))
        self.assertIsNone(self.verify())
        self.assertNotIn("balanceBefore", result.model_dump_json())
        self.assertNotIn("originalStack", result.model_dump_json())
        self.assertEqual(self.ticket.read_bytes(), before)
        original = self.journal.action(BODY, "sale_test")
        self.assertEqual(self.attempts.duplicate(*hosted.slot_goal(original))[0], "sale_test")
        self.assertFalse(self.session.lines)

    async def test_bag_slot_zero_is_zero_based(self):
        await self.sell(source="bag", slot=0)
        self.assertEqual(self.verify("sale_test").status, "completed")

    async def test_receipt_is_not_sufficient_without_quote(self):
        await self.sell(sale_id=OTHER)
        self.assertIsNone(self.verify())

    async def test_incomplete_wrong_owner_or_other_source(self):
        before = await self.sell()
        for value in [self.receipt.replace(old, new) for old, new in (
                ("COMPLETE", "COMMITTED"), ("reward.1=APPLIED", "reward.1=ISSUING"),
                ("reward.0=APPLIED", "reward.0=ISSUING"), (BODY, OTHER), (QUOTE, OTHER),
                ("83", "84"), ("chest", "bag"), ("quantity\"\\:1", "quantity\"\\:2"),
                ("CURRENCY\\:5", "CURRENCY\\:4"), ("ESCROW", "OTHER"), ("dGVzdA", "!"))] + [
                    "", self.receipt + "state=COMPLETE\n", "#" * 65537, "malformed\n" + self.receipt]:
            self.assertNotEqual(value, self.receipt)
            self.ticket.write_text(value)
            self.assertIsNone(self.verify())
        self.assertFalse(self.session.lines)
        self.assertEqual(self.journal.receipt(BODY, "sale_test"), before)

    async def test_no_source_or_changed_actor_no_evidence(self):
        await self.sell()
        self.spec.unlink()
        self.assertIsNone(self.verify())
        self.spec.write_text(json.dumps({**self.source, "scopeSha256": "a"*64}))
        self.assertIsNone(self.verify())
        self.spec.write_text(json.dumps(self.source))
        self.port.owned_epoch += 1
        self.assertIsNone(self.verify())

    async def test_no_confirm_after_lease_lost(self):
        original = await self.sell()
        with patch("sale_read.lease", side_effect=["original", "new"]):
            self.assertIsNone(self.verify())
        self.assertEqual(self.journal.receipt(BODY, "sale_test"), original)

    async def test_unknown_if_native_fingerprint_changed(self):
        await self.sell()
        with self.port.ledger.db as db:
            db.execute("UPDATE calls SET fingerprint='invalid' WHERE id='quote_test'")
        self.assertIsNone(self.verify())

    async def test_cooldown_using_seconds_and_exact_id(self):
        result = await self.record("/mycli cast selfheal", "test_cast", COOLDOWN)
        self.assertTrue(result.terminal)
        self.assertEqual(result.status, "rejected")
        self.assertFalse(result.data["effectsApplied"])
        self.assertEqual(result.retry_after_ms, 13000)
        goal = hosted.slot_goal(self.journal.action(BODY, "test_cast"))
        self.clock += 12
        self.assertEqual(self.attempts.duplicate(*goal)[-1], 1000)
        self.clock += 1
        self.assertIsNone(self.attempts.duplicate(*goal))

    async def test_prior_refusal_reopened_only_once(self):
        for skill, line in [("selfheal", COOLDOWN), ("mend", LOCKED)]:
            result = await self.record("/mycli cast " + skill, "test_cast_" + skill, line, old_cast=True)
            self.assertFalse(result.terminal)
        self.session.lines.clear()
        self.assertEqual(spell_read.reconcile_cast_refusals(self.port, self.attempts), 2)
        self.assertEqual(spell_read.reconcile_cast_refusals(self.port, self.attempts), 0)
        for skill in ["selfheal", "mend"]:
            result = self.journal.receipt(BODY, "test_cast_" + skill)
            self.assertEqual(result.status, "rejected")
            self.assertFalse(result.data["effectsApplied"])
        self.assertFalse(self.session.lines)

    async def test_no_migration_if_tampered(self):
        await self.record("/mycli cast selfheal", "test_cast", COOLDOWN, old_cast=True)
        with self.port.ledger.db as db:
            db.execute("UPDATE calls SET fingerprint='invalid' WHERE id='test_cast'")
        self.assertEqual(spell_read.reconcile_cast_refusals(self.port, self.attempts), 0)
        self.assertEqual(self.journal.receipt(BODY, "test_cast").status, "unknown")

    def test_not_ambiguous_cast(self):
        action = BodyAction(verb="command", request_id="cast_one", args={"line": "/mycli cast selfheal"})
        def judge(line, rid="cast_one"):
            result = ActionReceipt(verb="command", request_id=rid, status="completed", terminal=True,
                                   text="stdout:\n"+line)
            return gameplay_receipt(action, result, BODY)
        self.assertEqual(judge("圣愈术恢复了你的生命。").status,"completed")
        self.assertEqual(judge(COOLDOWN, "different").status, "unknown")
        for bad in (COOLDOWN + "\nstderr:\nother", "玩家 " + COOLDOWN, LOCKED, COOLDOWN + "\n"+COOLDOWN,
                    "圣愈术恢复了你的生命。\n"+COOLDOWN, "撤销失败", "x"*4100+"\n"+COOLDOWN):
            self.assertEqual(judge(bad).status, "unknown")
        self.assertEqual(judge('MC_RPG {"type":"cast_refusal","success":false,"changed":false}').data["receipt"]["type"], "MC_RPG")
