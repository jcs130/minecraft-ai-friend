"""Replay partial model arguments without using a player, live model or real chat log."""
import asyncio
import json

import httpx
import pytest

from agent_mc_harness.models import BodyEvent, BodySnapshot
from agent_mc_harness.npc import ModelClient, NpcPlanner, _villager_speech
from agent_mc_harness.runtime import Intent, PlanContext, Step
from test_native_villager import BODY, OTHER_PLAYER, PLAYER, RESIDENT, VillagerServer, make, now_ms
from test_server_npc import role


def line(**overrides):
    return Step(tool="body:chat", args={"text": "早安。", **overrides})


def turn(**overrides):
    return BodyEvent(kind="dialogue", body_id=BODY, body_kind="villager", text="你好",
                     data={"serverAttributed": True, "bodyId": BODY, "listenerId": BODY, "speakerId": PLAYER,
                           "eventId": "original", "deliveryScope": "private", "residentId": RESIDENT, **overrides})


@pytest.mark.parametrize("bad", [
    {"listenerId": PLAYER}, {"eventId": "original"}, {"eventId": None, "listenerId": PLAYER},
    {"listenerId": PLAYER, "silent": False}, {"eventId": "invented", "listenerId": PLAYER},
    {"silent": True}, {"nearbyOpening": True},
])
def test_unauthorized_model_routing_never_becomes_a_broadcast(bad):
    keep = Step(tool="body:observe")
    assert _villager_speech([line(**bad), keep], BODY, [], [], False) == [keep]
    assert _villager_speech([line(**bad)], BODY, [turn()], [], True) == []


@pytest.mark.parametrize("bad", [
    {"serverAttributed": False}, {"bodyId": OTHER_PLAYER}, {"listenerId": OTHER_PLAYER},
    {"eventId": None}, {"eventId": ""}, {"speakerId": "a name"},
])
def test_malformed_incoming_turn_stays_private(bad):
    assert _villager_speech([line()], BODY, [turn(**bad)], [], False) == []
    assert _villager_speech([line()], BODY, [], [], True) == []


def test_idle_greeting_does_not_bind_to_a_question_received_during_inference():
    async def scenario():
        server = VillagerServer()
        body = make(server)
        await body.spawn()
        try:
            [opening] = _villager_speech([line()], BODY, [], [], False)
            server.events = [{"sequence": 1, "eventId": "later", "residentId": RESIDENT, "bodyId": BODY,
                              "listenerId": BODY, "speakerId": OTHER_PLAYER, "text": "问路", "occurredAt": now_ms(),
                              "channel": "chat", "deliveryScope": "nearby", "world": "world"}]
            assert (await body.act(opening.action("opening_01"))).status == "accepted"
            assert server.writes == [{"action": "speak", "text": "早安。", "requestId": "opening_01"}]
            original = turn()
            [answer] = _villager_speech([line()], BODY, [original, turn(speakerId=OTHER_PLAYER, eventId="later")],
                                         [original], True)
            assert (await body.act(answer.action("original_02"))).status == "accepted"
            assert server.writes[-1] == {"action": "speak", "text": "早安。", "eventId": "original",
                                         "listenerId": PLAYER, "requestId": "original_02"}
        finally:
            await body.destroy()
    asyncio.run(scenario())


def test_planner_only_advertises_text_and_host_binds_the_private_turn():
    async def scenario():
        requests = []
        server = VillagerServer()
        body = make(server)
        await body.spawn()

        def respond(request):
            requests.append(json.loads(request.content))
            plan = {"steps": [{"tool": "body:chat", "args": {"text": "早安。"}}]}
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(plan)}}]})

        client = ModelClient("http://127.0.0.1:1/v1", "fixture", http=httpx.AsyncClient(transport=httpx.MockTransport(respond)))
        try:
            npc = role(body_kind="villager", body_id=BODY, allowed_tools=["body:observe", "body:chat", "body:move", "body:stop"])
            planner = NpcPlanner(npc, client)
            caps = body.capabilities()
            context = PlanContext(snapshot=BodySnapshot(life_state="alive"), dialogue=[turn()], capabilities=caps)
            steps = await planner(Intent(id="fixture", agent=npc.id, goal="回答刚才的问候", source_events=["original"]), context)
            facts = json.loads(requests[0]["messages"][-1]["content"])
            assert facts["capabilities"]["actions"]["chat"]["args"] == ["text"]
            assert "eventId" in caps.actions["chat"].args
            assert len(steps) == 1 and steps[0].args == {"text": "早安。", "eventId": "original", "listenerId": PLAYER}
        finally:
            await client.close()
            await body.destroy()
    asyncio.run(scenario())
