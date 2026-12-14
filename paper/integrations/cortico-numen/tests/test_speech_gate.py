"""Use the real local service handler and both SQLite ledgers, never a production body."""
import asyncio
import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
import hosted
from speech_gate import DISPATCHED, NearbySpeech

BODY = "10000000-0000-0000-0000-000000000012"
OWNER = "20000000-0000-0000-0000-000000000013"
FIRST, SECOND = "cd_first_001", "cd_other_002"


def say(op=FIRST, kind="chat", text="Come see the well."):
    return dict(op="act", verb=kind, args={"text": text}, request_id=op)


def query(op):
    return dict(op="result", request_id=op)


class Ready:
    attached = False

    def __init__(self, *_args):
        pass

    def state(self):
        return "ready"

    async def run(self, *, on_attached=None):
        return


class SpeechTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.config = self.root / "role.json"
        self.config.write_text(json.dumps({
            "bodyId": BODY, "ownerId": OWNER, "name": "SpeechQa", "serverId": "qa",
            "endpoint": "http://127.0.0.1:1/mcp", "tokenFile": str(self.root / "none"),
            "journalDirectory": temp.name,
        }))
        self.sends = []
        self.binding = {}
        self.facts = {"protocol": "qiandengji-hosted-body/v1", "roleUuid": BODY, "bodyKind": "numen",
                      "serverId": "qa", "mode": "harness", "epoch": 1, "fenced": True,
                      "dimension": "minecraft:aincrad", "ready": True}

    async def exchange(self, *messages, change=None, result="ok", clock=None):
        cfg, journal, body = hosted.load_body(self.config)
        frames = []
        gate = NearbySpeech(cfg, **({"clock":clock} if clock else {}))
        reads = 0

        async def rpc(operation, **kw):
            nonlocal reads
            await asyncio.sleep(0)
            if operation == "facts":
                reads += 1
                if change and reads == 2:
                    change(body, gate)
                return dict(self.facts)
            if operation != "call" or kw.get("tool") != "say":
                raise AssertionError(operation)
            rid = kw["id"]
            self.sends.append(rid)
            if result == "unknown":
                raise TimeoutError()
            return {"id": rid, "state": "partial", **self.binding,
                    "message": json.dumps({"success": True, "message": DISPATCHED})}

        stdin = io.StringIO("".join(json.dumps(dict(m, id=i+1)) + "\n" for i, m in enumerate(messages)))
        with (patch.object(body.port, "rpc", rpc), patch.object(body, "_connected", return_value=True),
              patch.object(body.port, "catalog", return_value=[hosted_action()]),
              patch.object(hosted, "load_body", return_value=(cfg, journal, body)),
              patch.object(hosted, "Control", Ready), patch.object(hosted, "send", frames.append),
              patch.object(hosted, "NearbySpeech", return_value=gate),
              patch.object(hosted.sys, "stdin", stdin)):
            await hosted.serve(self.config)
        return [next(r for r in frames if r.get("id")==i+1) for i in range(len(messages))]

    async def test_actual_burst_and_reload(self):
        # Observed gaps are between separate tool calls, not a replay of player text.
        times = iter([0., .901])
        one, two = [r["result"] for r in await self.exchange(say(), say(SECOND,"voice"), clock=lambda:next(times))]
        self.assertEqual(self.sends, [FIRST])
        self.assertEqual(one["voice"]["state"], "outbox_submitted")
        self.assertFalse(one["voice"]["listenerPlaybackVerified"])
        self.assertEqual(two["request_id"], SECOND)
        self.assertEqual(two["status"], "blocked_by_safety")
        self.assertTrue(two["dispatch_skipped"])
        self.assertFalse(two["data"]["effectsApplied"])
        self.assertEqual(two["reason"], "speech_alias_already_submitted")
        self.assertEqual(two["next_safe_args"], {"requestId":FIRST})
        self.assertEqual(two["voice"]["state"], "not_submitted")
        self.assertEqual(two["data"]["speech"], one["data"]["speech"])
        self.assertEqual(one["data"]["speech"], {"operationId":FIRST,"worldKey":"minecraft:aincrad",
                         "speakerUuid":BODY,"scope":"nearby","serverId":"qa"})
        replies = await self.exchange(query(SECOND), query(FIRST), say(SECOND, "voice"), say(SECOND,"voice","another"))
        self.assertEqual([r["result"] for r in replies[:3]], [two, one, two])
        self.assertEqual(replies[3]["error"], "request_id_conflict")
        self.assertEqual(self.sends, [FIRST])

    async def test_single_use_both_orders(self):
        frames = await self.exchange(say(FIRST,"voice"), say(SECOND), say("cd_third_003","voice"))
        self.assertEqual(self.sends, [FIRST, "cd_third_003"])
        self.assertEqual(frames[1]["result"]["previous_request_id"],FIRST)

    async def test_unknown_no_replay(self):
        rows = await self.exchange(say(), say(SECOND, "voice"),result="unknown")
        self.assertEqual(self.sends, [FIRST])
        self.assertEqual(rows[0]["result"]["status"], "unknown")
        self.assertEqual(rows[1]["result"]["reason"], "original_speech_unconfirmed")
        self.assertFalse(rows[1]["result"]["retry_allowed"])

    async def test_known_distinct(self):
        await self.exchange(say(), say(SECOND), say("cd_third_003","voice","Come see the well!"))
        self.assertEqual(self.sends, [FIRST,SECOND,"cd_third_003"])

    async def test_expiry(self):
        times = iter([1.,2.501])
        await self.exchange(say(), say(SECOND,"voice"), clock=lambda:next(times))
        self.assertEqual(self.sends, [FIRST,SECOND])

    async def test_world_instance_and_new_input(self):
        for i, change in enumerate((lambda b,g:self.facts.update(dimension="minecraft:overworld"),
                                    lambda b,g:self.facts.update(instanceId="run2"),
                                    lambda b,g:g.interrupt())):
            with self.subTest(case=i):
                self.sends.clear()
                a,b = f"first_id_{i}", f"second_id_{i}"
                await self.exchange(say(a), say(b,"voice"),change=change)
                self.assertEqual(self.sends, [a,b])

    async def test_no_cross_role_or_stale_fence(self):
        for i,key in enumerate(("roleUuid","epoch","serverId","dimension","fenced")):
            with self.subTest(field=key):
                orig = self.facts[key]
                self.facts[key]=None
                row, = await self.exchange(say(f"cd_speech_{i}"))
                self.assertEqual(row["result"]["reason"], "speech_scope_unverified")
                self.facts[key]=orig
        self.assertEqual(self.sends, [])

    async def test_same_id_concurrent(self):
        one,two = await self.exchange(say(),say())
        self.assertEqual(self.sends,[FIRST])
        self.assertEqual(one["result"],two["result"])

    async def test_binding_from_actual_outbox_required(self):
        self.binding = dict(operationId=FIRST, speakerUuid=BODY, worldKey="minecraft:aincrad",
                            hostedSpeechId="speech-11111111-2222-3333-4444-555555555555-7",
                            speechRequestId="b04d670c-fec8-3bc0-b7e3-749b6d1e5c46")
        rows = await self.exchange(say(), say(SECOND, "voice"))
        for row in rows:
            ref = row["result"]["data"]["speech"]
            self.assertEqual(ref["speechRequestId"], self.binding["speechRequestId"])
            self.assertEqual(ref["hostedSpeechId"], self.binding["hostedSpeechId"])
        for field in self.binding:
            with self.subTest(mismatched=field):
                key = "cd_test_" + field
                self.binding["operationId"] = key
                saved = self.binding[field]
                self.binding[field] = "wrong"
                frame, = await self.exchange(say(key))
                self.assertNotIn("speechRequestId", frame["result"]["data"].get("speech", {}))
                self.binding[field] = saved

    async def test_eight_observed_gaps_with_synthetic_text(self):
        gaps = [901, 447, 478, 390, 740, 454, 408, 458]
        times = iter(t for i, gap in enumerate(gaps) for t in (3*i, 3*i + gap / 1000))
        calls = [say(f"cd_burst_{i}_{kind}", kind, f"QA line {i}") for i in range(8)
                 for kind in ("chat", "voice")]
        frames = await self.exchange(*calls, clock=lambda: next(times))
        self.assertEqual(self.sends, [call["request_id"] for call in calls[::2]])
        self.assertEqual([r["result"]["previous_request_id"] for r in frames[1::2]], self.sends)

    async def test_generation_changes_during_read(self):
        def change(body, gate):
            body.port.epoch += 1
            self.facts["epoch"] += 1
        old, stale = await self.exchange(say(), say(SECOND, "voice"), change=change)
        self.assertEqual(self.sends, [FIRST])
        self.assertEqual(stale["result"]["reason"], "speech_scope_unverified")


def hosted_action():
    from agent_mc_harness.body.numen import NativeAction
    return NativeAction(name="say", description="test", input_schema={})
