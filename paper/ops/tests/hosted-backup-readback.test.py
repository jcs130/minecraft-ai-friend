import asyncio
import importlib.util
import json
import sqlite3
import tempfile
import unittest
from contextlib import asynccontextmanager, closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "hosted-backup-readback.py"
spec = importlib.util.spec_from_file_location("backup_readback", path)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)

BODY = "e08d2663-f76f-4c39-8b02-c02e87a29db3"
OWNER = "f51b8726-2ea1-490f-b7cc-be4291e75401"


class BackupReadbackTest(unittest.TestCase):
    def test_original_ids_use_latest_connection_without_mutating_the_ledger(self):
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            ledger = directory / "hosted-tasks.sqlite3"
            with closing(sqlite3.connect(ledger)) as db:
                db.execute("CREATE TABLE calls (id TEXT, body TEXT, epoch TEXT, status TEXT)")
                db.executemany("INSERT INTO calls VALUES (?, ?, ?, ?)", [
                    ("historical", BODY, "old", "unknown"),
                    ("current-complete", BODY, "current", "completed"),
                    ("original-request", BODY, "current", "unknown"),
                    ("different-role", OWNER, "current", "unknown"),
                ])
                db.commit()
            original_bytes = ledger.read_bytes()
            key = directory / "fixture-token"
            key.write_text("local-fixture", encoding="utf-8")
            seat = {"bodyId": BODY, "ownerId": OWNER, "name": "Original fixture", "serverId": "test",
                    "journalDirectory": raw, "tokenFile": str(key), "endpoint": "http://127.0.0.1:9/mcp"}
            facts = {"roleUuid": BODY, "bodyKind": "numen", "ready": True, "fenced": True, "mode": "harness",
                     "epoch": 7, "workPending": False}
            calls = []

            class Session:
                def __init__(self, *streams):
                    pass

                async def initialize(self):
                    pass

                async def __aenter__(self):
                    return self

                async def __aexit__(self, *_):
                    pass

                async def call_tool(self, tool, args):
                    calls.append((tool, args["companion"], args["op"], args.get("id")))
                    receipt = {"id": "original-request", "state": "blocked", "message": json.dumps({
                        "success": False, "message": "this turn was cut off: DISPOSE; nothing else ran",
                    })}
                    return SimpleNamespace(structured_content=facts if args["op"] == "facts" else receipt)

            @asynccontextmanager
            async def local_transport(*_):
                yield None, None

            with patch.object(probe, "connect", local_transport), patch.object(probe, "ClientSession", Session):
                readback = asyncio.run(probe.sample(seat, True))
                self.assertEqual(readback["originalReceipts"], [{"id": "original-request", "state": "blocked"}])
                self.assertEqual(calls, [("hosted_body", BODY, "facts", None),
                                         ("hosted_body", BODY, "result", "original-request")])
                calls.clear()
                facts["workPending"] = True
                self.assertNotIn("originalReceipts", asyncio.run(probe.sample(seat, True)))
                self.assertEqual(calls, [("hosted_body", BODY, "facts", None)])
            self.assertEqual(ledger.read_bytes(), original_bytes)


if __name__ == "__main__":
    unittest.main()
