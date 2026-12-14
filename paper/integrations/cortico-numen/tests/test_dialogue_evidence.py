"""Synthetic ASR through the actual native decoder and a temporary social mailbox."""
import asyncio
from datetime import datetime
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from agent_mc_harness.body.hosted_mcp import HostedMcpPort
from agent_mc_harness.models import BodyEvent

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from social import SocialDialogue
from voice import project_incoming_chat, project_incoming_voice

BODY, ACTOR, UTTERANCE, ORDER, WORLD, OWNER = [f"00000000-0000-0000-0000-{n:012d}" for n in range(1, 7)]
NOW = time.time_ns() // 1_000_000  # social.scan also checks the real mailbox file mtime.
CONTEXT = dict(speakerId=ACTOR, listenerId=BODY, speakerKind="player", world="minecraft:aincrad",
               worldId=WORLD, occurredAt=NOW-900, receivedAt=NOW-60, deliveryScope="nearby")
CAPTURE = dict(asrSource="svc_microphone", utteranceId=UTTERANCE, captureStartedAt=NOW-900, captureEndedAt=NOW-80)


def voice(mode="", **changes):
    suffix = f"{mode}_{UTTERANCE}_{BODY}" if mode else UTTERANCE
    data = dict(schema=1, eventId=f"qdvoice:{ACTOR}:voice_{suffix}", speaker="Example", channel="voice",
                text="一起去看看吗？", trusted=False, **CONTEXT, **CAPTURE)
    data.update(changes)
    return data


def project(row):
    return project_incoming_voice(BodyEvent(kind="chat", body_kind="numen", body_id=BODY, text=row["text"],
        data=dict(row, serverAttributed=True, nativeKind="qd_npc_dialogue")), BODY, now_ms=NOW)


class HostedSession:
    """Exercise HostedMcpPort's own lease transitions against a synthetic hosted_body endpoint."""

    def __init__(self):
        self.boot, self.epoch, self.mode = None, 0, "paused"
        self.rows = []

    async def call_tool(self, tool, args):
        identity = (args["companion"], args["expectedOwner"], args["expectedName"], args["serverId"])
        if tool != "hosted_body" or identity != (BODY, OWNER, "Test", "test"):
            raise AssertionError("unexpected body binding")
        op = args["op"]
        if op == "attach" and self.boot is None:
            self.boot, self.epoch = args["boot"], args["epoch"]
        elif op == "transition":
            if self.boot is None or args["boot"] != self.boot or args["epoch"] != self.epoch + 1:
                raise AssertionError("invalid lease transition")
            self.mode, self.epoch = args["mode"], args["epoch"]
        elif op != "capabilities" and (args["boot"], args["epoch"]) != (self.boot, self.epoch):
            raise AssertionError("stale control fence")

        value = dict(protocol="qiandengji-hosted-body/v1", roleUuid=BODY, serverId="test",
                     ready=True, fenced=True, mode=self.mode, epoch=self.epoch)
        if op == "capabilities":
            value.update(stableIdentity=True, serverFence=True, persistedReceipts=True, receiptRecovery="ready")
        elif op == "catalog":
            value.update(tools=[dict(name="lua")])
        elif op == "observe":
            count = len(self.rows)
            prefix = f"Native inbox snapshot (newest first, read-only, {count}/{count} pending): "
            value.update(sampledAt=NOW, text=prefix + json.dumps(self.rows))
        elif op == "facts":
            # Protocol v1 supplies the level key only on facts, as dimension.
            value.update(sampledAt=NOW, dimension="minecraft:aincrad")
        elif op not in ("attach", "transition", "heartbeat"):
            raise AssertionError(op)
        return SimpleNamespace(isError=False, structuredContent=value)


class DialogueEvidence(unittest.TestCase):
    def test_mcp_preserves_capture_and_repeated_observe_is_silent(self):
        async def run(directory):
            session = HostedSession()
            port = HostedMcpPort(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
                                      name="Test", serverId="test", journalDirectory=directory), session=session)
            try:
                await port.open()
                self.assertTrue(port.attached)
                self.assertEqual((session.mode, session.epoch), ("harness", port.owned_epoch))
                session.rows.append(dict(id="1", type="qd_npc_dialogue", text=json.dumps(voice()), at=NOW))
                event, = await port.events()
                self.assertTrue(event.data["serverAttributed"])
                self.assertIs(event.data["trusted"], False)
                result = project_incoming_voice(BodyEvent(kind=event.kind_hint, body_kind="numen", body_id=BODY,
                    text=event.text, data=event.data), BODY, now_ms=NOW)
                self.assertEqual({k: result[k] for k in CONTEXT | CAPTURE}, CONTEXT | CAPTURE)
                self.assertFalse(result["trusted"])
                self.assertEqual(await port.events(), [])
            finally:
                await port.close()
            self.assertEqual(session.mode, "paused")
        with TemporaryDirectory() as directory:
            asyncio.run(run(directory))

    def test_original_envelope_and_legacy_id(self):
        for mode in ("", "direct", "group"):
            row = voice(mode)
            for key in CAPTURE:
                del row[key]
            event = project(row)
            self.assertEqual(event["eventId"], row["eventId"])
            self.assertEqual(event["utteranceId"], UTTERANCE)
            self.assertEqual(event["quiet"], not mode)
            self.assertNotIn("captureEndedAt", event)
            self.assertNotIn("asrSource", event)

    def test_invalid_or_conflicting_provenance_is_rejected(self):
        for changes in (dict(utteranceId=ORDER), dict(asrSource="local"), dict(speakerKind="npc"),
                        dict(listenerId=ACTOR), dict(speakerId=BODY), dict(deliveryScope="private"), dict(selfCaption=True),
                        dict(world="overworld"), dict(worldId="fake"), dict(captureEndedAt=True),
                        dict(captureStartedAt=NOW-800), dict(captureEndedAt=NOW-5), dict(receivedAt=NOW+1),
                        dict(eventId=f"qdvoice:{ACTOR}:voice_group_{UTTERANCE}_{ACTOR}")):
            with self.subTest(changes=changes):
                self.assertIsNone(project(voice(**changes)))
        partial = voice()
        del partial["asrSource"]
        self.assertIsNone(project(partial))

    def test_npc_text_remains_text(self):
        data = voice(channel="npc_chat", speakerKind="npc", eventId=f"qdvoice:{ACTOR}:npc_{ORDER}")
        def chat():
            return project_incoming_chat(BodyEvent(kind="chat", body_kind="numen", body_id=BODY, text=data["text"],
                data=dict(data, serverAttributed=True, nativeKind="qd_npc_dialogue")), BODY, now_ms=NOW)
        self.assertIsNone(chat())
        for key in CAPTURE:
            del data[key]
        self.assertEqual(chat()["speakerKind"], "npc")
        self.assertNotIn("utteranceId", chat())

    def mailbox(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name) / BODY
        folder.mkdir()
        clock = patch("social._now_ms", return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)
        box = SocialDialogue(folder, BODY, owns_body=lambda: True)
        request = dict(schemaVersion=1, kind="social_dialogue", id=ORDER, maidId=BODY, speakerName="Example",
                       channel="nearby", medium="voice", replyModes=["text"], message="去哪里？",
                       status="accepted", at=NOW-50, **CONTEXT, **CAPTURE)
        path = folder / (ORDER + "-request.json")
        return box, request, path

    def test_social_reply_stays_bound_to_order_and_cannot_replay(self):
        box, request, path = self.mailbox()
        path.write_text(json.dumps(request))
        event, = box.scan()
        self.assertEqual((event["eventId"], event["utteranceId"], event["channel"]), (ORDER, UTTERANCE, "nearby"))
        self.assertEqual(round(datetime.fromisoformat(event["at"]).timestamp() * 1000), request["at"])
        self.assertEqual({k: event[k] for k in CONTEXT | CAPTURE}, CONTEXT | CAPTURE)
        self.assertFalse(box.scan())
        self.assertEqual(box.answer(UTTERANCE, "可以", "text")["status"], "rejected")
        self.assertEqual(box.answer(ORDER, "可以", "text")["status"], "accepted")
        answer = json.loads((path.parent / (ORDER + "-answer.json")).read_bytes())
        self.assertEqual(answer["id"], ORDER)
        self.assertEqual(box.answer(ORDER, "再试一次", "text")["status"], "accepted")
        self.assertEqual(json.loads((path.parent / (ORDER + "-answer.json")).read_bytes()), answer)

    def test_only_original_order_can_confirm_result_and_sent_is_not_heard(self):
        box, request, path = self.mailbox()
        path.write_text(json.dumps(request))
        self.assertTrue(box.scan())
        result_file = path.parent / (ORDER + "-result.json")
        result = request | dict(status="answered", replyMode="text", captionRecipients=1)
        for conflict in [dict(id=UTTERANCE), dict(utteranceId=ORDER), dict(listenerId=ACTOR)]:
            result_file.write_text(json.dumps(result | conflict))
            self.assertEqual(box.result(ORDER)["status"], "unknown")
        result_file.write_text(json.dumps(result))
        with patch("social._now_ms", return_value=NOW+130000):
            self.assertEqual(box.result(ORDER)["status"], "answered")
            self.assertFalse(box.result(ORDER)["hearingVerified"])

    def test_social_cannot_change_utterance_or_refresh_expired_capture(self):
        box, request, path = self.mailbox()
        for changes in [dict(channel="private"), dict(listenerId=ACTOR), dict(speakerKind="npc"),
                        dict(occurredAt=NOW-120001, captureStartedAt=NOW-120001)]:
            path.write_text(json.dumps(request | changes))
            self.assertFalse(box.scan())
        path.write_text(json.dumps(request))
        self.assertTrue(box.scan())
        path.write_text(json.dumps(request | dict(utteranceId=WORLD)))
        self.assertEqual(box.answer(ORDER, "去公会", "text")["status"], "rejected")

    def test_legacy_order_has_no_synthetic_asr_identity_or_time(self):
        box, request, path = self.mailbox()
        path.write_text(json.dumps({k: v for k, v in request.items()
                                    if k not in CONTEXT | CAPTURE or k == "speakerId"}))
        event, = box.scan()
        self.assertEqual((event["eventId"], event["listenerId"]), (ORDER, BODY))
        self.assertFalse(event.keys() & (CAPTURE.keys() | {"occurredAt", "receivedAt", "world"}))
