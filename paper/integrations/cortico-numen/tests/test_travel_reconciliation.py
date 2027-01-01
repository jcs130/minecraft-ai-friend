import asyncio
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from contextlib import ExitStack
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
import hosted
from agent_mc_harness.models import ActionReceipt, BodyAction, BodySnapshot
from goal_attempts import GoalAttempts
from tracked_travel import server_request_id, project_travel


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

    async def exchange_frames(self, messages, original_read=None, *, attached=False, recovery=False):
        config, journal, body = hosted.load_body(self.config)
        self.live_journal = journal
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
            with ExitStack() as stack:
                if recovery:
                    self.mock_lease = stack.enter_context(patch.object(hosted, "lease", return_value=("epoch", "one")))
                    stack.enter_context(patch("fenced_walk.native_idle", return_value={"bodyReady": True}))
                if attached:
                    async def attach(_, *, on_attached=None):
                        await on_attached()
                    stack.enter_context(patch.object(ReadyControl, "run", attach))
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

    async def test_directory_keywords_and_dimension_do_not_dispatch_or_invent_a_trip(self):
        for i, line in enumerate(("/mycli goto list", "mycli teleport ＨＥＬＰ --json",
                                  "/mycli 传送 OverWorld --JSON", "/mycli goto minecraft:overworld")):
            with self.subTest(line=line):
                rid = f"invalid_target_{i}"
                gate = (await self.exchange(request_id=rid, line=line))["result"]
                self.assertEqual((gate["request_id"], gate["status"], gate["reason"]),
                                 (rid, "rejected", "unknown_destination"))
                self.assertTrue(gate["terminal"] and gate["dispatch_skipped"])
                self.assertFalse(gate["retry_allowed"])
                self.assertEqual((gate["next_safe_read"], gate["next_safe_args"]),
                                 ("numen_command", {"line": "/mycli waypoint"}))
                self.assertNotIn("receipt", gate["data"])
                self.assertEqual((await self.exchange("result", rid))["result"], gate)
                self.assertEqual((await self.exchange(request_id=rid, line=line))["result"], gate)
                self.assertEqual((await self.exchange(request_id=rid))["error"], "request_id_conflict")
        self.assertEqual(self.calls, [])
        self.assertEqual(self.position, FAR)

    async def test_help_flags_are_local_receipts_not_unconfirmed_teleports(self):
        from tracked_travel import travel_target, tracked_command
        for i, line in enumerate(("/mycli goto --help", "mycli teleport -H --json",
                                  "/mycli 传送  --HELP --JSON", "/mycli goto －－ｈｅｌｐ")):
            rid = f"not_a_trip_{i}"
            with self.subTest(line=line):
                action = BodyAction(verb="command", args={"line": line}, request_id=rid)
                if "--" in line or "-H" in line:
                    self.assertIsNone(travel_target(action))
                    with self.assertRaisesRegex(ValueError, "not_a_tracked_travel_action"):
                        tracked_command(BODY, action)
                gate = (await self.exchange(request_id=rid, line=line))["result"]
                self.assertEqual(gate["status"], "rejected")
                self.assertEqual(gate["reason"], "unknown_destination")
                self.assertEqual(gate["next_safe_args"], {"line": "/mycli waypoint"})
                self.assertEqual(gate["next_safe_command"], "/mycli waypoint")
                self.assertTrue(gate["terminal"] and gate["dispatch_skipped"])
                self.assertFalse(gate["retry_allowed"])
                self.assertEqual((await self.exchange("result", rid))["result"], gate)
                self.assertEqual((await self.exchange(request_id=rid, line=line))["result"], gate)
                self.assertEqual((await self.exchange(request_id=rid))["error"], "request_id_conflict")
        self.assertEqual(self.calls, [])
        self.assertEqual(self.position, FAR)

    def test_help_does_not_capture_other_actions_or_force_new_tracking(self):
        from tracked_travel import invalid_destination, travel_target
        for line in ("/mycli status --help", "/mycli goto", "/mycli goto --json",
                     "/mycli goto result " + self.server_id, "/mycli goto personal:--help",
                     "/mycli goto shared:help", "/mycli goto village --json",
                     "/mycli goto village --request-id " + self.server_id):
            with self.subTest(line=line):
                action = BodyAction(verb="command", args={"line":line}, request_id=NEW)
                self.assertIsNone(invalid_destination(action, travel_target(action)))
        action = BodyAction(verb="chat", args={"line":"/mycli goto --help"}, request_id=NEW)
        self.assertIsNone(invalid_destination(action, None))

    async def test_missing_read_can_never_replay_or_settle_trip(self):
        self.seed()
        self.original_reply = dict(schemaVersion=1, requestId=self.server_id,
                                   status="unknown", reason="request_not_found",
                                   terminal=False, retryable=False)
        missing = (await self.exchange("result", ORIGINAL))["result"]
        self.assertEqual(missing["status"], "unknown")
        self.assertFalse(missing["terminal"] or missing["retry_allowed"])
        self.assertEqual(missing["data"]["next_safe_args"], {"requestId": ORIGINAL})
        self.assertIn("不要轮询", missing["text"])
        gate = (await self.exchange())["result"]
        self.assertEqual(gate["reason"], "same_goal_has_unconfirmed_outcome")
        self.assertEqual(gate["previous_request_id"], ORIGINAL)
        self.assertTrue(gate["dispatch_skipped"])
        self.assertIn("先做无关的事", gate["text"])
        self.assertEqual(self.position, FAR)
        self.original_reply = self.old_arrived
        recovered = (await self.exchange("result", ORIGINAL))["result"]
        self.assertEqual((recovered["request_id"], recovered["status"]), (ORIGINAL, "completed"))
        self.assertNotIn("不要轮询", recovered["text"])
        self.assertEqual(set(self.calls), {f"/mycli goto result {self.server_id} --json"})

    async def test_old_reserved_target_reconciles_before_new_input_gate(self):
        line = "/mycli goto list"
        self.original = BodyAction(verb="command", args={"line": line}, request_id=ORIGINAL)
        self.seed(legacy=True)
        self.original_reply = dict(schemaVersion=1, requestId=self.server_id, target="list",
                                   status="denied", reason="unknown_destination", terminal=True, spentMana=0)
        gate = (await self.exchange(line=line))["result"]
        self.assertEqual(gate["previous_request_id"], ORIGINAL)
        self.assertEqual(gate["data"]["previousReceipt"], self.original_reply)
        self.assertEqual(gate["next_safe_args"], {"line": "/mycli waypoint"})
        self.assertEqual((await self.exchange("result", ORIGINAL))["result"]["status"], "rejected")
        self.assertEqual((await self.exchange(line=line, request_id=EXPLICIT))["result"]["reason"],
                         "unknown_destination")
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"])
        self.assertEqual(self.position, FAR)

    async def test_denied_result_and_recent_gate_keep_the_rejection_and_read_only_next_step(self):
        self.seed(recent=True)
        self.original_reply = dict(schemaVersion=1, requestId=self.server_id, target="village",
                                   status="denied", reason="in_activity", terminal=True, spentMana=0)
        result = (await self.exchange("result", ORIGINAL))["result"]
        self.assertEqual(result["data"]["next_safe_command"], "/mycli status")
        self.assertEqual(result["data"]["receipt"], self.original_reply)
        gate = (await self.exchange())["result"]
        self.assertEqual(gate["reason"], "same_goal_recently_attempted")
        self.assertGreater(gate["retry_after_ms"], 0)
        self.assertEqual(gate["data"]["previousStatus"], "rejected")
        self.assertEqual(gate["data"]["nextCommand"], "/mycli status")
        self.assertEqual(gate["next_safe_args"], {"line": "/mycli status"})
        self.assertNotIn("/mycli goto", gate["text"])
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"])
        self.assertEqual(self.position, FAR)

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

    def pending_travel(self, *, with_column=False):
        journal = hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            if with_column:
                walk = BodyAction(verb="move", name=hosted.DIRECT_WALK, request_id="old_column",
                                  args=dict(x=17, z=30, dimension="minecraft:overworld", column=True))
                journal.begin(BODY, walk)
                journal.settle(BODY, ActionReceipt(request_id=walk.request_id, verb="move", status="unknown", terminal=False))
            journal.begin(BODY, self.original)
            GoalAttempts(journal, BODY).remember(GOAL, ORIGINAL)
            pending = dict(schemaVersion=1, requestId=self.server_id, status="pending", reason="loading",
                           terminal=False, spentMana=0, target="village")
            original = ActionReceipt(request_id=ORIGINAL, verb="command", terminal=True, status="completed",
                                     text="ok\nstdout:\nMC_TRAVEL_REQUEST " + json.dumps(pending))
            self.prior = project_travel(BODY, self.original, original)
            self.assertEqual(self.prior.status, "accepted")
            journal.settle(BODY, self.prior)
        finally:
            journal.close()

    def receipt(self, rid=ORIGINAL):
        journal = hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            return journal.receipt(BODY, rid)
        finally:
            journal.close()

    async def test_attach_recovers_exact_arrival_without_replaying_or_releasing_walk(self):
        self.pending_travel(with_column=True)
        await self.exchange_frames([{"id":"check","op":"status"}], recovery=True, attached=True)
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"])
        self.assertEqual(self.receipt().status, "completed")
        self.assertEqual(self.receipt().data["receipt"], self.old_arrived)
        self.assertEqual(self.position, FAR)
        self.assertEqual(self.receipt("old_column").status, "unknown")
        await self.exchange_frames([{"id":"idle","op":"recovery_check"}], recovery=True)
        self.assertEqual(len(self.calls), 1)

    async def test_attach_recovers_historical_trip_without_changing_a_later_terminal(self):
        self.pending_travel()
        journal = hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            latest = BodyAction(verb="inventory", request_id="recent_inventory")
            journal.begin(BODY, latest)
            observed = ActionReceipt(request_id=latest.request_id, verb="inventory", status="completed", terminal=True)
            journal.settle(BODY, observed)
        finally:
            journal.close()
        await self.exchange_frames([{"id":"check","op":"status"}], recovery=True, attached=True)
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"])
        self.assertEqual(self.receipt().status, "completed")
        self.assertEqual(self.receipt(latest.request_id), observed)
        self.assertEqual(self.position, FAR)

    async def test_idle_recovers_denial_without_travel(self):
        self.pending_travel()
        self.original_reply = dict(schemaVersion=1, requestId=self.server_id, target="village",
                                   status="denied", reason="insufficient_mana", terminal=True, spentMana=0)
        await self.exchange_frames([{"id":"idle","op":"recovery_check"}], recovery=True)
        self.assertEqual(self.receipt().status, "rejected")
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"])

    async def test_pending_points_to_trip_not_stopped_column_and_bounds_reads(self):
        self.pending_travel(with_column=True)
        self.original_reply = self.prior.data["receipt"]
        frames = await self.exchange_frames([dict(id="act", op="act", verb="inventory",
                                                  request_id="read_after_trip", args={})], recovery=True)
        gate = next(f["result"] for f in frames if f.get("id") == "act")
        self.assertEqual(gate["original_request_id"], ORIGINAL)
        self.assertEqual(gate["next_safe_args"], {"requestId": ORIGINAL})
        self.assertTrue(gate["dispatch_skipped"])
        self.assertEqual(self.receipt(), self.prior)
        self.assertEqual(self.position, FAR)
        self.assertEqual(self.calls, [f"/mycli goto result {self.server_id} --json"])
        await self.exchange_frames([dict(id=str(i), op="recovery_check") for i in range(6)], recovery=True)
        self.assertEqual(len(self.calls), 2)

    async def test_malformed_or_foreign_result_does_not_change_head(self):
        self.pending_travel()
        for change in (dict(requestId="wrong"), dict(target="other"), dict(terminal=False),
                       dict(spentMana=-1), dict(arrival={}), dict(arrival=dict(ARRIVAL,y=float("nan"))),
                       dict(arrival=dict(ARRIVAL,dimension=""))):
            self.original_reply = dict(self.old_arrived, **change)
            await self.exchange_frames([dict(id="check",op="recovery_check")], recovery=True)
            self.assertEqual(self.receipt(), self.prior)
        self.assertEqual(set(self.calls), {f"/mycli goto result {self.server_id} --json"})

    async def test_timeout_changed_lease_or_head_never_settles_the_old_trip(self):
        self.pending_travel()

        async def timeout():
            raise TimeoutError

        async def changed_lease():
            self.mock_lease.return_value = ("epoch", "two")
            return self.old_arrived

        async def changed_head():
            self.live_journal.begin(BODY, BodyAction(verb="inventory", request_id="other_action"))
            return self.old_arrived

        for read in (timeout, changed_lease, changed_head):
            await self.exchange_frames([dict(id="check",op="recovery_check")], read, recovery=True)
            self.assertEqual(self.receipt(), self.prior)
        await self.exchange_frames([dict(id="check",op="recovery_check")], recovery=True)
        self.assertEqual(len(self.calls), 3)
