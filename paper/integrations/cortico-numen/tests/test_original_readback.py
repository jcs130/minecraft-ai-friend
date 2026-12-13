from contextlib import asynccontextmanager
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
import hosted

BODY = "10000000-0000-0000-0000-000000000011"
OWNER = "20000000-0000-0000-0000-000000000021"
ORIGINAL = "original_action_qa"
COMMAND = "/mycli tasks status"


class OriginalReadbackTest(unittest.IsolatedAsyncioTestCase):
    async def run_bridge(self, *, control_state, line=None, packet=None, query=None, configure=None):
        with TemporaryDirectory() as workspace:
            root = Path(workspace)
            config_file = root / "role.json"
            config_file.write_text(json.dumps({
                "bodyId": BODY, "ownerId": OWNER, "name": "QaReplay", "serverId": "qa",
                "endpoint": "http://127.0.0.1:1/mcp", "tokenFile": str(root / "not-used"),
                "journalDirectory": str(root),
            }))
            config, journal, body = hosted.load_body(config_file)
            if line:
                journal.begin(BODY, hosted.BodyAction(verb="command", args={"line": line}, request_id=ORIGINAL))
            calls, frames = [], []

            class Session:
                async def call_tool(self, tool, args):
                    calls.append((tool, args))
                    if isinstance(packet, Exception):
                        raise packet
                    return SimpleNamespace(isError=False, structuredContent=packet)

            @asynccontextmanager
            async def connect():
                yield Session()

            class PausedControl:
                attached = False

                def __init__(self, *_args):
                    pass

                def state(self):
                    return control_state() if callable(control_state) else control_state

                async def run(self, *, on_attached=None):
                    return

            if configure:
                configure(body)
            if query is None:
                query = {"op": "result", "request_id": ORIGINAL}
            inbox = io.StringIO(json.dumps({"id": "one-frame", **query}) + "\n")
            with (patch.object(body.port, "_mcp_session", connect),
                  patch.object(hosted, "load_body", return_value=(config, journal, body)),
                  patch.object(hosted, "Control", PausedControl),
                  patch.object(hosted, "send", frames.append),
                  patch.object(hosted.sys, "stdin", inbox)):
                await hosted.serve(config_file)

            for tool, args in calls:
                self.assertEqual(tool, "hosted_body")
                self.assertEqual((args["op"], args["id"]), ("result", ORIGINAL))
                self.assertEqual((args["companion"], args["expectedOwner"], args["expectedName"], args["serverId"]),
                                 (BODY, OWNER, "QaReplay", "qa"))
            ledger = hosted.ActionJournal(root / "cortico-actions.sqlite3")
            try:
                record = ledger.action(BODY, ORIGINAL)
                final = ledger.receipt(BODY, ORIGINAL)
            finally:
                ledger.close()
            return next(frame for frame in frames if frame.get("id") == "one-frame"), calls, record, final

    async def test_reads_original_during_warm_or_repair_without_attach(self):
        packet = {"id": ORIGINAL, "state": "partial",
                  "message": json.dumps({"success": True, "message": "ok \u00b7 1 call \u00b7 0 s\nstdout:\nMC_TASKS current"})}
        for state in ("receipt_recovery_pending", "receipt_recovery_unavailable", "transport_recovering"):
            with self.subTest(state=state):
                frame, calls, _, final = await self.run_bridge(control_state=state, line=COMMAND, packet=packet)
                self.assertEqual(len(calls), 1)
                result = frame["result"]
                self.assertEqual((result["request_id"], result["status"], result["terminal"]),
                                 (ORIGINAL, "completed", True))
                self.assertEqual(result["text"], "MC_TASKS current")
                self.assertEqual(final.status, "completed")

    async def test_mismatched_or_unconfirmed_native_result_stays_unknown(self):
        for packet in (
            {"id": "different_original", "state": "completed", "message": "unrelated"},
            {"id": ORIGINAL, "roleUuid": "different-body", "state": "completed", "message": "unrelated"},
            {"id": ORIGINAL, "state": "unknown", "message": "original still unconfirmed"},
            TimeoutError("receipt query unavailable"),
        ):
            with self.subTest(packet=packet):
                frame, calls, _, final = await self.run_bridge(
                    control_state="receipt_recovery_pending", line=COMMAND, packet=packet)
                self.assertEqual(len(calls), 1)
                result = frame["result"]
                self.assertEqual((result["request_id"], result["status"], result["terminal"]),
                                 (ORIGINAL, "unknown", False))
                self.assertFalse(result["retry_allowed"])
                self.assertIsNone(final)

    async def test_compound_actions_keep_their_own_source_of_truth(self):
        for line in ("/mycli goto guild", "/mycli inventory backpack status"):
            with self.subTest(line=line):
                frame, calls, _, final = await self.run_bridge(control_state="receipt_recovery_pending", line=line)
                self.assertFalse(calls)
                self.assertEqual(frame["result"]["status"], "unknown")
                self.assertIsNone(final)

    async def test_unregistered_id_is_not_read_from_native(self):
        frame, calls, _, _ = await self.run_bridge(control_state="receipt_recovery_pending")
        self.assertFalse(calls)
        self.assertEqual(frame["error"], "request_id_not_found")

    async def test_snapshot_interrupted_by_repair_reports_state(self):
        state = "ready"

        def configure(body):
            async def disconnected_snapshot():
                nonlocal state
                state = "transport_recovering"
                raise ConnectionError("stream closed during snapshot")

            body.snapshot = disconnected_snapshot

        frame, calls, _, _ = await self.run_bridge(
            control_state=lambda: state, configure=configure, query={"op": "status"},
        )
        self.assertFalse(calls)
        self.assertEqual(frame["result"]["control"], "transport_recovering")
        self.assertIsNone(frame["result"]["snapshot"])

    async def test_progression_precheck_cannot_reserve_after_transport_starts_recovery(self):
        state = "ready"

        async def interrupted_precheck(*_args):
            nonlocal state
            state = "transport_recovering"

        with patch.object(hosted, "inspect_progress", interrupted_precheck):
            frame, calls, record, _ = await self.run_bridge(
                control_state=lambda: state,
                query={"op": "act", "verb": "command", "request_id": ORIGINAL,
                       "args": {"line": "/mycli guild exam start inventory_basic"}},
            )
        self.assertFalse(calls)
        self.assertEqual(frame["result"]["status"], "rejected")
        self.assertIn("transport_recovering", frame["result"]["text"])
        self.assertIsNone(record)
