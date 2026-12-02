from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))

from agent_mc_harness.models import ActionReceipt
from backpack import make_backpack, project_backpack, read_backpack


class MinepacksReceiptTests(unittest.IsolatedAsyncioTestCase):
    body_id = "b0000000-0000-4000-a000-000000000001"
    request = "deposit_1"
    item = "minecraft:oak_planks"

    def native(self, **changes):
        record = {"schemaVersion": 1, "scope": "minepacks_self", "playerUuid": self.body_id,
                  "requestId": self.request, "operation": "deposit", "itemId": self.item,
                  "status": "completed", "moved": 1, "proofVerified": True,
                  "reason": "verified_native_transfer", **changes}
        return ActionReceipt(request_id="server_tx", verb="command", status="completed", terminal=True,
                             text="ok · 1 call\nstdout:\nMC_BACKPACK " + json.dumps(record))

    def action(self):
        return make_backpack({"operation": "deposit", "itemId": self.item}, self.request)

    def test_request_validates_item_and_action_without_opening_arbitrary_commands(self):
        self.assertEqual(self.action().args["line"], f"/mycli inventory backpack deposit {self.request} {self.item}")
        with self.assertRaises(ValueError):
            make_backpack({"operation": "retrieve", "itemId": "minecraft:dirt; op other"}, self.request)
        with self.assertRaises(ValueError):
            make_backpack({"operation": "status", "itemId": self.item}, self.request)

    def test_accept_then_terminal_uses_original(self):
        pending = project_backpack(self.body_id, self.action(), self.native(status="accepted"))
        self.assertEqual((pending.request_id, pending.status, pending.terminal), (self.request, "accepted", False))
        terminal = project_backpack(self.body_id, self.action(), self.native())
        self.assertEqual((terminal.request_id, terminal.status, terminal.terminal), (self.request, "completed", True))
        self.assertTrue(terminal.data["receipt"]["proofVerified"])

    def test_foreign_and_incomplete_receipts_never_confirm_transfer(self):
        for changes in ({"moved": 0}, {"operation": "retrieve"}, {"playerUuid": "somebody-else"},
                        {"requestId": "other_request"}, {"scope": "player_inventory"}):
            outcome = project_backpack(self.body_id, self.action(), self.native(**changes))
            self.assertEqual(outcome.status, "unknown")
            self.assertFalse(outcome.terminal)

    async def test_retrieval_of_original_result_prefers_a_new_read_only_command(self):
        test = self

        class Body:
            async def act(self, action):
                test.assertEqual(action.args["line"], f"/mycli inventory backpack result {test.request}")
                test.assertNotEqual(action.request_id, test.request)
                return test.native()

        receipt = await read_backpack(Body(), self.body_id, self.action())
        self.assertEqual(receipt.request_id, self.request)
        self.assertEqual(receipt.status, "completed")

    def test_requested_status_does_not_assume_exact_transfer(self):
        action = make_backpack({"operation": "status"}, "status_001")
        status = project_backpack(self.body_id, action,
                                  self.native(requestId="", operation="status", itemId="", moved=0))
        self.assertEqual(status.status, "completed")
        self.assertTrue(status.terminal)
