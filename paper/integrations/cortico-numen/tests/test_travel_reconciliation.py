import asyncio
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
import hosted
from agent_mc_harness.models import ActionReceipt, BodyAction, BodySnapshot
from goal_attempts import GoalAttempts
from tracked_travel import server_request_id


BODY = "10000000-0000-0000-0000-000000000012"
ORIGINAL = "old_village_travel"
NEW = "new_village_travel"
EXPLICIT = "explicit_village_travel"
GOAL = "travel:village"
LINE = "/mycli goto village"
ARRIVAL = {"dimension": "minecraft:overworld", "x": -543.5, "y": 67, "z": -439.5}
FAR = {"x": -1550, "y": 64, "z": -2618}


class ReadyControl:
    attached = False

    def __init__(self, *_args):
        pass

    def state(self):
        return "ready"

    async def run(self, *, on_attached=None):
        return


class TravelReconciliationTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        workspace = TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        self.config = self.root / "role.json"
        self.config.write_text(json.dumps({
            "bodyId": BODY, "ownerId": "test-owner", "name": "QaTraveler", "serverId": "qa",
            "endpoint": "http://127.0.0.1:1/mcp", "tokenFile": str(self.root / "unused"),
            "journalDirectory": str(self.root),
        }), encoding="utf-8")
        self.original = BodyAction(verb="command", args={"line": LINE}, request_id=ORIGINAL)
        self.server_id = server_request_id(BODY, self.original)
        self.old_arrived = self.arrived(self.server_id)
        self.original_reply = self.old_arrived
        self.position = FAR.copy()
        self.calls = []

    def arrived(self, server_id):
        return {"schemaVersion": 1, "requestId": server_id, "target": "village", "status": "arrived",
                "reason": "ok", "terminal": True, "spentMana": 6, "arrival": ARRIVAL}

    def seed(self, *, legacy=False, recent=False):
        ledger = hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            ledger.begin(BODY, self.original)
            if not legacy:
                GoalAttempts(ledger, BODY, clock=lambda: time.time() - (0 if recent else 3600)).remember(GOAL, ORIGINAL)
            ledger.settle(BODY, ActionReceipt(request_id=ORIGINAL, verb="command", status="accepted", terminal=False))
        finally:
            ledger.close()

    async def exchange(self, op="act", request_id=NEW, *, line=LINE):
        message = {"id": "one", "op": op, "request_id": request_id}
        if op == "act":
            message.update(verb="command", args={"line": line})
        frames = await self.exchange_frames([message])
        return next(frame for frame in frames if frame.get("id") == "one")

    async def exchange_frames(self, messages, original_read=None):
        config, journal, body = hosted.load_body(self.config)
        frames = []

        async def act(action):
            command = action.args["line"]
            self.calls.append(command)
            if command == f"/mycli goto result {self.server_id} --json":
                evidence = await original_read() if original_read else self.original_reply
            else:
                prefix = "/mycli goto village --request-id "
                self.assertTrue(command.startswith(prefix), command)
                native_id = command.removeprefix(prefix).removesuffix(" --json")
                self.assertNotEqual(native_id, self.server_id)
                self.position = {key: ARRIVAL[key] for key in ("x", "y", "z")}
                evidence = self.arrived(native_id)
            text = "ok\nstdout:\n" + ("MC_TRAVEL_REQUEST " + json.dumps(evidence) if evidence else "no receipt")
            return ActionReceipt(request_id=action.request_id, verb="command", status="completed", terminal=True, text=text)

        body.port.attached, body.port.owned_epoch, body.port.lease_mode = True, body.port.epoch, "harness"

        async def snapshot():
            facts = dict(protocol="qiandengji-hosted-body/v1", bodyKind="numen", roleUuid=BODY,
                         name=config["name"], serverId=config["serverId"], mode="harness", ready=True,
                         fenced=True, epoch=body.port.epoch, dimension=ARRIVAL["dimension"],
                         position=[self.position[a] for a in "xyz"])
            return BodySnapshot(life_state="alive", position=self.position, dimension=ARRIVAL["dimension"],
                                raw={"facts": facts})

        inbox = io.StringIO("".join(json.dumps(message) + "\n" for message in messages))
        with (patch.object(body, "act", act), patch.object(body, "snapshot", snapshot),
              patch.object(hosted, "load_body", return_value=(config, journal, body)),
              patch.object(hosted, "Control", ReadyControl), patch.object(hosted, "send", frames.append),
              patch.object(hosted.sys, "stdin", inbox)):
            await hosted.serve(self.config)
        return frames

    async def test_reconciles_old_arrival_without_reporting_a_new_arrival_or_replaying(self):
        self.seed()
        gate = (await self.exchange())["result"]
        old_query = f"/mycli goto result {self.server_id} --json"
        self.assertEqual(self.calls, [old_query])
        self.assertEqual((gate["request_id"], gate["status"], gate["reason"]),
                         (NEW, "blocked_by_safety", "previous_request_reconciled"))
        self.assertTrue(gate["dispatch_skipped"])
        self.assertEqual(gate["previous_request_id"], ORIGINAL)
        self.assertEqual(gate["data"]["previousReceipt"], self.old_arrived)
        self.assertEqual(gate["next_safe_read"], "numen_status")
        self.assertEqual((await self.exchange())["result"], gate)
        self.assertEqual((await self.exchange("result"))["result"], gate)
        self.assertEqual((await self.exchange(line="/mycli goto guild"))["error"], "request_id_conflict")
        self.assertEqual((await self.exchange("result", ORIGINAL))["result"]["status"], "completed")
        snapshot = (await self.exchange("status"))["result"]["snapshot"]
        self.assertEqual(snapshot["position"], FAR)
        self.assertEqual(snapshot["worldKey"], ARRIVAL["dimension"])
        self.assertEqual(snapshot["ownerId"], "test-owner")
        self.assertRegex(snapshot["generation"], "^[0-9a-f]{64}$")
        self.assertNotIn("raw", snapshot)
        self.assertEqual(self.calls, [old_query])
        fresh = (await self.exchange(request_id=EXPLICIT))["result"]
        self.assertEqual((fresh["request_id"], fresh["status"]), (EXPLICIT, "completed"))
        self.assertEqual(self.calls[-1], f"/mycli goto village --request-id {fresh['data']['serverRequestId']} --json")
        self.assertEqual((await self.exchange("status"))["result"]["snapshot"]["position"], self.position)
        self.assertNotEqual(self.position, FAR)

    async def test_foreign_or_missing_receipt_never_drops_original_guard_or_resubmits(self):
        self.seed(legacy=True)
        self.original_reply = self.arrived("unrelated-server-id")
        gate = (await self.exchange())["result"]
        self.assertEqual((gate["request_id"], gate["status"], gate["reason"]),
                         (NEW, "blocked_by_safety", "same_goal_has_unconfirmed_outcome"))
        self.assertEqual((gate["previous_request_id"], gate["next_safe_read"]), (ORIGINAL, "numen_result"))
        self.assertEqual(gate["next_safe_args"], {"requestId": ORIGINAL})
        self.assertEqual((await self.exchange())["result"], gate)
        self.original_reply = None
        following = (await self.exchange(request_id=EXPLICIT))["result"]
        self.assertEqual((following["reason"], following["previous_request_id"]), (gate["reason"], ORIGINAL))
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"] * 2)
        self.assertEqual(self.position, FAR)

    async def test_recent_arrival_keeps_same_goal_cooldown_and_skips_new_dispatch(self):
        self.seed(recent=True)
        self.assertEqual((await self.exchange("result", ORIGINAL))["result"]["status"], "completed")
        gate = (await self.exchange())["result"]
        self.assertEqual((gate["request_id"], gate["status"], gate["reason"]),
                         (NEW, "blocked_by_safety", "same_goal_recently_attempted"))
        self.assertGreater(gate["retry_after_ms"], 0)
        self.assertNotIn("nextCommand", gate["data"])
        self.assertEqual(len(self.calls), 1)

    async def test_concurrent_terminal_read_is_not_overwritten_by_slow_unknown(self):
        self.seed()
        second_answered = asyncio.Event()

        async def original_read():
            if len(self.calls) == 1:
                await asyncio.wait_for(second_answered.wait(), timeout=2)
                return None
            second_answered.set()
            return self.old_arrived

        frames = await self.exchange_frames([
            {"id": "blocked", "op": "act", "verb": "command", "request_id": NEW, "args": {"line": LINE}},
            {"id": "read", "op": "result", "request_id": ORIGINAL},
        ], original_read)
        results = {frame["id"]: frame["result"] for frame in frames if "id" in frame}
        self.assertEqual(results["read"]["status"], "completed")
        self.assertEqual(results["blocked"]["reason"], "previous_request_reconciled")
        self.assertEqual((await self.exchange("result", ORIGINAL))["result"], results["read"])
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"] * 2)
