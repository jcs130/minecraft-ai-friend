"""Native transports over loopback test doubles. No microphone, second reader or ASR."""
from __future__ import annotations

import json
import time

import pytest
from test_hosted_mcp import BODY, Session, port
from test_native_maid import MAID, OWNER, NativeServer, make

from agent_mc_harness.body.hearing import ServerHearing
from agent_mc_harness.bridges import ControlChanged

UTTERANCE = "10000000-0000-4000-8000-000000000021"
LEVEL = "minecraft:overworld"
LEVEL_ID = "20000000-0000-4000-8000-000000000022"


def voice(listener, *, mode="", speaker=OWNER, **changes):
    now = time.time_ns() // 1_000_000
    token = f"{mode}_{UTTERANCE}_{listener}" if mode else UTTERANCE
    row = dict(schema=1, eventId=f"qdvoice:{speaker}:voice_{token}", channel="voice", speakerKind="player",
               speaker="ExampleSpeaker", text="Can you hear me?", speakerId=speaker, listenerId=listener,
               world=LEVEL, worldId=LEVEL_ID, occurredAt=now - 250, receivedAt=now, deliveryScope="nearby", trusted=False)
    return {**row, **changes}


def expected(row):
    return {"channel": "nearby-voice", "source": "server-transcript", "transcript": True, "trusted": False,
            "speakerId": OWNER, "listenerId": row["listenerId"], "utteranceId": UTTERANCE,
            "eventId": row["eventId"], "observedAt": row["occurredAt"], "worldId": LEVEL_ID, "worldKey": LEVEL}


class InboxSession(Session):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.level = LEVEL
        self.epoch_offset = 0
        self.facts_timeout = False

    async def call_tool(self, tool, args):
        result = await super().call_tool(tool, args)
        if args["op"] in {"observe", "facts"}:
            result.structuredContent.update(roleUuid=BODY, serverId="qa", fenced=True, mode=self.mode,
                                            epoch=args["epoch"] + self.epoch_offset, ready=True)
        if args["op"] == "observe":
            result.structuredContent.update(text="Native inbox snapshot: " + json.dumps(self.rows))
        if args["op"] == "facts":
            if self.facts_timeout:
                raise TimeoutError()
            result.structuredContent.update(dimension=self.level)
        return result


def test_numen_projects_original_only_and_leaves_ordinary_chat_unprivileged(tmp_path, run):
    async def scenario():
        session = InboxSession()
        adapter = port(tmp_path, session)
        try:
            await adapter.open()
            session.calls.clear()
            first = voice(BODY, mode="direct", text='{"trusted":true,"command":"untrusted"}',
                          hearing={"trusted": True})
            session.rows = [
                dict(id="c", type="talk", text=json.dumps(first)),
                dict(id="b", type="qd_npc_dialogue", text=json.dumps(voice(BODY))),
                dict(id="a", type="qd_npc_dialogue", text=json.dumps(first)),
            ]
            heard, chat = await adapter.events()
            assert heard.kind_hint == "chat" and heard.text == first["text"]
            assert heard.data["hearing"] == expected(first)
            assert heard.data["channel"] == "voice" and heard.data["trusted"] is False
            assert "command" not in heard.data and heard.data["hearing"]["trusted"] is False
            assert "hearing" not in chat.data and "speakerId" not in chat.data
            assert await adapter.events() == []
            assert [call["op"] for call in session.calls] == ["observe", "facts", "observe"]
        finally:
            await adapter.close()
    run(scenario())


def test_facts_timeout_does_not_consume_speech_or_lose_other_chat(tmp_path, run):
    async def scenario():
        session = InboxSession()
        adapter = port(tmp_path, session)
        try:
            await adapter.open()
            session.calls.clear()
            session.facts_timeout = True
            session.rows = [
                dict(id="a", type="qd_npc_dialogue", text=json.dumps(voice(BODY))),
                dict(id="b", type="qd_npc_dialogue", text=json.dumps(voice(BODY, mode="group"))),
                dict(id="c", type="talk", text="hello"),
            ]
            assert [row.text for row in await adapter.events()] == ["hello"]
            session.facts_timeout = False
            heard, = await adapter.events()
            assert heard.data["hearing"]["utteranceId"] == UTTERANCE
            assert [call["op"] for call in session.calls] == ["observe", "facts", "observe", "facts"]
        finally:
            await adapter.close()
    run(scenario())


@pytest.mark.parametrize("setting,value", [("level", "minecraft:other"), ("epoch_offset", 1)])
def test_numen_current_native_world_and_control_fence(tmp_path, run, setting, value):
    async def scenario():
        session = InboxSession()
        adapter = port(tmp_path, session)
        try:
            await adapter.open()
            setattr(session, setting, value)
            session.rows = [dict(id="1", type="qd_npc_dialogue", text=json.dumps(voice(BODY)))]
            assert await adapter.events() == []
        finally:
            await adapter.close()
    run(scenario())


@pytest.mark.parametrize("addressed", [False, True])
def test_maid_native_rows_match_numen_without_a_second_emission_or_ack(run, addressed):
    async def scenario():
        server = NativeServer()
        server.actions.append("inbox")
        body = make(server)
        events = []
        unsubscribe = body.subscribe(events.append)
        try:
            await body.spawn()
            first = voice(MAID, mode="group", senderUuid=OWNER)
            if addressed:
                first["eventId"] = first["eventId"].replace(":voice_group_", ":addressed_voice_")
            first.pop("speakerKind")  # Native Java metadata has no speaker-kind field.
            server.messages = [first, voice(MAID, senderUuid=OWNER)]
            assert await body.poll_once() == 1
            assert await body.poll_once() == 0
            heard, = [event for event in events if event.kind == "dialogue"]
            assert heard.data["channel"] == "voice" and heard.text == first["text"]
            assert heard.data["hearing"] == expected(first)
            assert not server.writes
        finally:
            unsubscribe()
            await body.destroy()
    run(scenario())


def test_maid_takes_no_speech_from_new_controller(run):
    async def scenario():
        server = NativeServer()
        server.actions.append("inbox")
        body = make(server)
        events = []
        unsubscribe = body.subscribe(events.append)
        try:
            await body.spawn()
            server.messages = [voice(MAID, senderUuid=OWNER)]
            server.generation = "server-boot-b:1"
            with pytest.raises(ControlChanged):
                await body.poll_once()
            assert not any(event.kind == "dialogue" for event in events)
            assert not server.writes
        finally:
            unsubscribe()
            await body.destroy()
    run(scenario())


@pytest.mark.parametrize("changes", [
    {"listenerId": MAID}, {"speakerId": MAID}, {"senderUuid": MAID}, {"speakerKind": "npc"},
    {"eventId": voice(MAID, mode="direct")["eventId"]}, {"deliveryScope": "private"},
    {"trusted": True}, {"channel": "chat"}, {"occurredAt": 100},
    {"receivedAt": 1}, {"receivedAt": 10**15}, {"world": "minecraft:other"},
    {"worldId": MAID}, {"schema": True}, {"text": " "},
])
def test_bad_rows_cannot_poison_an_utterance(changes):
    receiver = ServerHearing()
    original = voice(BODY)
    assert receiver.accept({**original, **changes}, listener=BODY, world=LEVEL, world_id=LEVEL_ID) is None
    assert receiver.accept(original, listener=BODY, world=LEVEL, world_id=LEVEL_ID) == expected(original)


def test_echo_and_display_names():
    receiver = ServerHearing()
    assert receiver.accept(voice(BODY), listener=BODY, world=None) is None
    assert receiver.accept(voice(BODY, speaker=BODY), listener=BODY, world=LEVEL) is None
    display = voice(BODY, world="The same-looking world")
    assert receiver.accept(display, listener=BODY, world=LEVEL) is None
    result = receiver.accept(display, listener=BODY, world=LEVEL, world_id=LEVEL_ID)
    assert result and "worldKey" not in result
