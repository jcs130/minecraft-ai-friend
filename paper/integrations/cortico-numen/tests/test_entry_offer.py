"""A hosted body gets a voluntary, expiring entry choice instead of a hidden GUI."""
import json
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from agent_mc_harness.models import ActionReceipt, BodyAction
from gameplay import command_display, gameplay_receipt
from team_travel import structured_command

TOKEN = "00000000-0000-4000-8000-000000000005"
ENTER = "/mycli dungeon enter aincrad_01"
OFFER = ENTER + " --confirm " + TOKEN
NOW = time.time_ns() // 1_000_000
RECORD = dict(schemaVersion=1, activityType="site_dungeon", action="enter", id="aincrad_01",
              success=False, reason="confirmation_required", requiresConfirmation=True,
              confirmationId=TOKEN, expiresAt=NOW+45000, nextCommand=OFFER,
              equipmentWarnings=[dict(name="Example", missing=["头盔"])])
PREFIX = "MC_SITE_DUNGEON_RESULT "


class EntryOfferTest(unittest.TestCase):
    def intent(self, line):
        return BodyAction(verb="command", request_id="test_entry_01", args=dict(line=line))

    def view(self, *rows, command=ENTER, echo=ENTER+" --json", now=NOW, cut=False):
        action = self.intent(command)
        stdout = "\n".join(PREFIX+json.dumps(row, ensure_ascii=False) for row in rows)
        full = ('ok · 1 call\nreturned: {numen_command_receipt = {command = "' + echo +
                '", output = {}}}\nstdout:\n' + stdout)
        raw = ActionReceipt(request_id=action.request_id, verb="command", status="completed", terminal=True,
                            text=full[:32] if cut else full, data=dict(id=action.request_id, state="partial",
                            message=json.dumps(dict(success=True, message=full))))
        saved = gameplay_receipt(action, raw).model_dump(mode="json")
        original = json.dumps(saved)
        with patch("gameplay.time.time_ns", return_value=now*1_000_000):
            result = command_display(action, saved)
        self.assertEqual(json.dumps(saved), original)
        return result

    def test_only_change_wire_format_and_keep_original_request_and_choice(self):
        for line in (ENTER, OFFER, ENTER+" --json", OFFER+" --json"):
            original = self.intent(line)
            wire = structured_command(original)
            self.assertEqual(wire.request_id, original.request_id)
            self.assertEqual(original.args["line"], line)
            self.assertEqual(wire.args["line"], line.removesuffix(" --json")+" --json")
        for suffix in (" --help", " --dry-run", " --confirm test", " --other", " --json --json"):
            original = self.intent(ENTER + suffix)
            self.assertIs(structured_command(original), original)

    def test_no_arrival_on_warning_and_full_receipt_survives_display_clip(self):
        output = self.view(RECORD, cut=True)
        self.assertEqual(output["status"], "rejected")
        self.assertFalse(output["data"]["arrivalVerified"])
        self.assertEqual(output["data"]["equipmentWarnings"], RECORD["equipmentWarnings"])
        self.assertEqual(output["data"]["nextCommand"], OFFER)
        self.assertIn(OFFER, output["text"])
        self.assertNotIn("--confirm", output["data"]["next_safe_command"])

    def test_never_use_old_unrelated_wrong_or_multiple_offers(self):
        for changed in (dict(confirmationId="wrong"), dict(id="other"), dict(activityType="other"),
                        dict(nextCommand=OFFER+" help"), dict(nextCommand=OFFER.replace("01", "02")),
                        dict(nextCommand="/mycli goto guild"), dict(expiresAt=True), dict(expiresAt=NOW+45001),
                        dict(action="join"), dict(requiresConfirmation=False), dict(schemaVersion=2)):
            self.assertNotIn(TOKEN, json.dumps(self.view(RECORD | changed)))
        for result in (self.view(RECORD, RECORD), self.view(RECORD, echo=ENTER),
                       self.view(RECORD, now=RECORD["expiresAt"])):
            self.assertNotIn(TOKEN, json.dumps(result))

    def test_async_dispatch_does_not_prove_arrival(self):
        empty = self.view(command=OFFER, echo=OFFER+" --json")
        self.assertFalse(empty["data"]["arrivalVerified"])
        self.assertEqual(empty["data"]["next_safe_command"], "/mycli dungeon status aincrad_01 --json")
        arrived = dict(schemaVersion=1, activityType="site_dungeon", action="enter", id="aincrad_01",
                       success=True, reason="success", position=[4, 70, 12], world="aincrad")
        self.assertTrue(self.view(arrived, command=OFFER, echo=OFFER+" --json")["data"]["arrivalVerified"])
        self.assertFalse(self.view(arrived | dict(position=None))["data"]["arrivalVerified"])
