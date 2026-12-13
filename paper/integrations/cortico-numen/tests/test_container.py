import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
import hosted
from agent_mc_harness.body.numen import PortResult
from agent_mc_harness.models import NativeAction
from container_view import measured_container


BODY = "10000000-0000-0000-0000-000000000013"
MENU = "ContainerMerchant"
RID = "qa_container_close"


class ReadyControl:
    attached = False

    def __init__(self, *_args):
        pass

    def state(self):
        return "ready"

    async def run(self, *, on_attached=None):
        return


class ContainerTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.config = root / "role.json"
        self.config.write_text(json.dumps({"bodyId": BODY, "ownerId": "qa-owner", "name": "QaContainer",
            "serverId": "qa", "tokenFile": str(root / "not-used"), "journalDirectory": str(root),
            "endpoint": "http://127.0.0.1:1/mcp"}), encoding="utf-8")
        self.native = []
        self.native_status = "completed"

    async def call(self, args=None, *, rid=RID, result=False, marker=None):
        cfg, journal, body = hosted.load_body(self.config)
        body._set_state("ready")
        body.port.tools = [NativeAction(name="lua")]
        packet = {"id": "frame", "op": "result", "request_id": rid} if result else {
            "id": "frame", "op": "act", "verb": "native", "name": "container", "request_id": rid, "args": args}
        frames = []

        async def run_native(tool, arguments, request_id):
            self.native.append((tool, arguments["code"], request_id))
            return PortResult(self.native_status, "ok\nstdout:\n" + (marker or "no native facts"))

        with (patch.object(body.port, "call", run_native),
              patch.object(hosted, "load_body", return_value=(cfg, journal, body)),
              patch.object(hosted, "Control", ReadyControl), patch.object(hosted, "send", frames.append),
              patch.object(hosted.sys, "stdin", io.StringIO(json.dumps(packet) + "\n"))):
            await hosted.serve(self.config)
        return next(frame for frame in frames if frame.get("id") == "frame")

    async def test_status_and_safe_close_use_own_frames_and_preserve_original_id(self):
        view = (await self.call({"operation": "status"}, rid="qa_container_status",
            marker=f"QD_CONTAINER status observed {MENU} 1 0 0 1 ready_to_close"))["result"]
        self.assertEqual(view["status"], "completed")
        self.assertEqual(view["data"], {"kind": "container", "operation": "status", "menu": MENU,
            "open": True, "cursorOccupied": False, "temporarySlotsOccupied": False, "canClose": True,
            "reason": "ready_to_close", "changed": False})
        args = {"operation": "close", "expectedMenu": view["data"]["menu"]}
        close = (await self.call(args, marker="QD_CONTAINER close closed InventoryMenu 0 0 0 0 closed"))["result"]
        self.assertEqual((close["request_id"], close["status"], close["data"]["changed"]), (RID, "completed", True))
        self.assertEqual((await self.call(args))["result"], close)
        self.assertEqual((await self.call(result=True))["result"], close)
        conflict = await self.call({"operation":"close", "expectedMenu":"CraftingMenu"})
        self.assertEqual(conflict["error"], "request_id_conflict")
        self.assertEqual([x[2] for x in self.native], ["qa_container_status", RID])

    async def test_bad_close_argument_never_calls_native(self):
        for args in ({"operation":"close"}, {"operation":"close", "expectedMenu":"bad menu"},
                     {"operation":"status", "expectedMenu":MENU}, {"operation":"close", "expectedMenu":MENU, "at":[1,1,1]}):
            with self.subTest(args=args):
                self.assertIn("invalid_container_request", (await self.call(args))["error"])
        self.assertEqual(self.native, [])

    async def test_rejection_or_missing_proof_does_not_claim_a_close(self):
        args = {"operation":"close", "expectedMenu":MENU}
        marker = f"QD_CONTAINER close refused {MENU} 1 1 0 0 cursor_occupied"
        rejected = (await self.call(args, marker=marker))["result"]
        self.assertEqual((rejected["status"], rejected["data"]["reason"]), ("rejected", "cursor_occupied"))
        self.assertFalse(rejected["data"]["changed"])
        before = f"QD_CONTAINER status observed {MENU} 1 0 0 1 ready_to_close"
        unknown = (await self.call(args, rid="qa_close_unknown", marker=before))["result"]
        self.assertEqual((unknown["status"], unknown["terminal"], unknown["data"]["next_safe_args"]),
                         ("unknown", False, {"requestId":"qa_close_unknown"}))

    def test_contradictory_duplicate_and_wrong_operation_markers_never_close(self):
        complete = "QD_CONTAINER close closed InventoryMenu 0 0 0 0 closed"
        rejected = f"QD_CONTAINER close refused {MENU} 1 1 0 0 cursor_occupied"
        wrong_view = f"QD_CONTAINER close closed {MENU} 1 0 0 0 closed"
        wrong_cursor = "QD_CONTAINER close closed InventoryMenu 0 1 0 0 closed"
        for text in (complete + "\n" + rejected, complete + "\n" + complete, wrong_view, wrong_cursor):
            with self.subTest(text=text):
                projected = measured_container(PortResult("completed", "stdout:\n" + text), "close", RID)
                self.assertEqual((projected.status, projected.data["next_safe_args"]), ("unknown", {"requestId": RID}))
        status = measured_container(PortResult("completed", "stdout:\n" + complete), "status", RID)
        self.assertEqual((status.status, status.data["changed"]), ("failed", False))

    def test_known_not_dispatched_failure_and_ambiguous_execution_are_distinct(self):
        for packet in (PortResult("rejected", "recovery warming", {"dispatched": False}),
                       PortResult("rejected", "Hosted control unavailable; this new action was not dispatched.")):
            projected = measured_container(packet, "close", RID)
            self.assertEqual((projected.status, projected.data["reason"], projected.data["changed"]),
                             ("rejected", "not_dispatched", False))
        for status in ("failed", "rejected"):
            projected = measured_container(PortResult(status, "Interrupted execution"), "close", RID)
            self.assertEqual((projected.status, projected.data["next_safe_args"]),
                             ("unknown", {"requestId": RID}))

    async def test_craft_container_status_and_safe_close_preserve_original_id(self):
        view = (await self.call({"operation": "status"}, rid="qa_craft_status",
            marker="QD_CONTAINER status observed CraftContainer 1 0 0 1 ready_to_close"))["result"]
        self.assertEqual(view["status"], "completed")
        self.assertEqual(view["data"], {"kind": "container", "operation": "status", "menu": "CraftContainer",
            "open": True, "cursorOccupied": False, "temporarySlotsOccupied": False, "canClose": True,
            "reason": "ready_to_close", "changed": False})
        args = {"operation": "close", "expectedMenu": "CraftContainer"}
        close = (await self.call(args, rid="qa_craft_close",
            marker="QD_CONTAINER close closed InventoryMenu 0 0 0 0 closed"))["result"]
        self.assertEqual((close["request_id"], close["status"], close["data"]["changed"]),
                         ("qa_craft_close", "completed", True))
        self.assertEqual((await self.call(args, rid="qa_craft_close"))["result"], close)
        self.assertEqual([x[2] for x in self.native], ["qa_craft_status", "qa_craft_close"])
