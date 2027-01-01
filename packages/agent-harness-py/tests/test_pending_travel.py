"""A native expedition pending outside the dispatch journal is never a completed plan."""
import asyncio
import hashlib
import json
import time
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest

from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.life_loop import LifeProposal
from agent_mc_harness.models import BodyEvent
from agent_mc_harness.npc import DIALOGUE_GOAL, IDLE_GOAL, ModelClient, NpcHost, NpcPlanner, NpcRole
from agent_mc_harness.resident_trace import correlation_hash
from agent_mc_harness.runtime import Intent, PlanContext
from test_maid_social_planning import VisiblePlayers, peer
from agent_mc_harness.models import utcnow
from test_native_maid import MAID, OWNER, OTHER, make


WORLD = "minecraft:overworld"
WORLD_ID = str(uuid4())
GENERATION = hashlib.sha256(b"server-boot-a:1").hexdigest()

class Visit(VisiblePlayers):
    def __init__(self):
        super().__init__()
        self.actions.append("guard")
        self.players = [peer(OTHER, "Neighbor", 4)]
        self.navigation_target = OTHER
        self.extra = {}

    def __call__(self, request):
        result = super().__call__(request)
        if json.loads(request.content).get("arguments", {}).get("action") != "context":
            return result
        packet = result.json()
        box = packet["result"]["content"][0]
        data = json.loads(box["text"])
        data["data"].update(loaded=True, physicalController="native_body", sampledAt=utcnow().isoformat(),
                            workPending=False, generationSha256=GENERATION, worldUuid=WORLD_ID, instanceId=None,
                            worldKey=WORLD, nativeGuardDelegated=False)
        data["data"].update(self.extra)
        box["text"] = json.dumps(data)
        return httpx.Response(result.status_code, json=packet)


TRIP = str(uuid4())


def setup_host(path, respond):
    world = Visit()
    world.actions.append("ack")
    world.extra["resident"] = {
        "loaded": True, "maidId": MAID, "activeRequest": "none",
        "expedition": {"leaderId": OTHER, "state": "inspect_original_travel", "pendingTravelRequestId": TRIP},
    }
    role = NpcRole(id="visitor", name="旅人", owner_id=UUID(OWNER), character_id=UUID(MAID),
                   body_id=UUID(MAID), body_kind="maid", provider="tokenplan", model="qa",
                   persona="Choose how to respond.", default_native_guard=True,
                   activity_review_seconds=60, interval_seconds=30,
                   allowed_tools=["body:move", "body:observe", "body:native:guard", "body:chat"])
    model = ModelClient("http://127.0.0.1:1/v1", "qa", http=httpx.AsyncClient(transport=httpx.MockTransport(respond)))
    body = make(world, scope=role.scope("qa-server"))
    body.world_key = WORLD
    host = NpcHost(role, body, NpcPlanner(role, model), None, ActionJournal(path), continuous_life=True)
    return world, host, model


def question(**changes):
    data = dict(eventId=OTHER + ":original_call", speakerId=OTHER, listenerId=MAID, recipientId=MAID,
                deliveryScope="addressed", channel="chat", ownerId=OWNER, maidId=MAID,
                serverAttributed=True, worldId=WORLD_ID, receivedAt=int(time.time() * 1000))
    data.update(changes)
    return BodyEvent(kind="dialogue", body_kind="maid", body_id=MAID, text="附近有集市吗？", data=data)


def test_stuck_travel_stops_empty_plans_until_native_review(tmp_path, monkeypatch):
    async def exercise():
        world, host, model = setup_host(tmp_path / "travel.sqlite", lambda _: pytest.fail("No model needed"))
        await host.body.spawn()
        original = host.body.snapshot
        checks = []
        plans = []

        async def sample():
            checks.append(True)
            if len(checks) == 2:
                host.next_plan = time.monotonic() + 300
                world.extra["resident"]["expedition"] = {"state": "nearby", "leaderId": OTHER}
                world.extra["generationSha256"] = "0" * 64
            elif len(checks) == 3:
                assert not plans
                status = host.autonomy_status()
                assert status["state"] == "waiting_for_travel_review" and status["needsAttention"]
                assert status["travelReview"] == dict(reason="inspect_original_travel",
                                                       requestHash=correlation_hash(TRIP), retryAllowed=False)
                assert not status["pendingRequests"]
                assert TRIP not in json.dumps(status)
                del world.extra["generationSha256"]
            host.wake.set()
            return await original()

        def submit(goal, **kwargs):
            plans.append(goal)
            host.pausing = True
            return Intent(id="reviewed", agent=host.role.id, goal=goal)

        monkeypatch.setattr(host.body, "snapshot", sample)
        monkeypatch.setattr(host.runtime, "submit_intent", submit)
        try:
            await asyncio.wait_for(host._actor_loop(host.body.identity()), 2)
            assert plans == [IDLE_GOAL]
            assert host.autonomy_status()["travelReview"] is None
            assert not world.writes
        finally:
            await host.close()
            await model.close()
    asyncio.run(exercise())


def test_live_inbox_during_held_expedition_never_replays_or_acts(tmp_path, monkeypatch):
    async def exercise():
        calls = []

        def respond(request):
            calls.append(json.loads(json.loads(request.content)["messages"][1]["content"])["message"])
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"reply":"你想逛哪家店？"}'}}]})

        world, host, model = setup_host(tmp_path / "hold.sqlite", respond)
        world.actions.append("inbox")
        now = datetime.now(UTC)
        fresh = OTHER + ":new_call"
        old = OTHER + ":old_call"
        world.messages = [
            dict(senderUuid=OTHER, eventId=old, text="旧消息", receivedAt=(now - timedelta(hours=4)).isoformat()),
            dict(senderUuid=OTHER, eventId=fresh, text="去逛商店吗？", receivedAt=now.isoformat()),
        ]
        journal = host.journal
        spawn, settle = host.body.spawn, journal.settle
        served = asyncio.Event()

        async def attach():
            await spawn()
            await host.body.poll_once()

        def confirm(body_id, receipt):
            settle(body_id, receipt)
            host.wake.set()
            if journal.acknowledged(MAID, fresh) and journal.acknowledged(MAID, old):
                served.set()

        monkeypatch.setattr(host.body, "spawn", attach)
        monkeypatch.setattr(journal, "settle", confirm)
        running = asyncio.create_task(host.run())
        try:
            await asyncio.wait_for(served.wait(), 8)
            assert calls == ["去逛商店吗？"]
            assert [w["action"] for w in world.writes] == ["speak", "ack", "ack"]
            assert [w["eventId"] for w in world.writes[1:]] == [fresh, old]
            assert not journal.unresolved(MAID)
            assert journal.replied(MAID, fresh) and not journal.replied(MAID, old)
            assert host.autonomy_status()["state"] == "waiting_for_travel_review"
            assert TRIP not in str(world.calls)
        finally:
            running.cancel()
            await asyncio.gather(running, return_exceptions=True)
            await host.close()
            await model.close()
    asyncio.run(exercise())


@pytest.mark.parametrize("case", [
    "answer", "silent", "not_delegated", "idle", "rest", "paused", "busy", "overheard", "untrusted", "wrong_listener",
    "private", "other_world", "missing_original", "ledger_unavailable", "new_generation", "new_trip",
    "reviewed_during_reply", "late", "operator_hold", "new_order", "model_action", "model_command",
])
def test_only_new_addressed_speech_and_its_own_ack_during_hold(tmp_path, case):
    async def exercise():
        calls = []

        def respond(request):
            facts = json.loads(json.loads(request.content)["messages"][1]["content"])
            calls.append(facts)
            assert TRIP not in str(facts)
            assert facts["message"] == msg.text
            answer = {"reply": "" if case == "silent" else "我还不确定，先问问当地人吧。"}
            if case == "model_action":
                answer["steps"] = [{"tool": "body:move", "args": {"x": 3, "y": 4, "z": 5}}]
            if case == "model_command":
                answer["reply"] = "/travel-resume"
            if case == "new_generation":
                world.extra["generationSha256"] = "0" * 64
            if case == "new_trip":
                expedition["pendingTravelRequestId"] = str(uuid4())
            if case == "reviewed_during_reply":
                expedition.clear()
                expedition.update(state="nearby", leaderId=OTHER)
            if case == "late":
                msg.data["receivedAt"] -= 180_000
            if case == "operator_hold":
                host.pausing = True
            if case == "new_order":
                host.desktop_request_id = "new"
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(answer)}}]})

        world, host, model = setup_host(tmp_path / "travel.sqlite", respond)
        resident = world.extra["resident"]
        expedition = resident["expedition"]
        if case == "not_delegated":
            expedition["state"] = "not_delegated"
        if case == "rest":
            resident["sleeping"] = True
        if case == "paused":
            host.life_loop.apply(host.role, LifeProposal(goal="Stay put", status="paused"))
        if case == "busy":
            resident["activeRequest"] = "busy"
        if case == "missing_original":
            expedition.pop("pendingTravelRequestId")
        if case == "ledger_unavailable":
            expedition["state"] = "travel_ledger_unavailable"
        msg = question(**{
            "overheard": {"deliveryScope": "nearby"}, "untrusted": {"serverAttributed": False},
            "wrong_listener": {"listenerId": OTHER}, "private": {"channel": "private"},
            "other_world": {"worldId": str(uuid4())},
        }.get(case, {}))
        key = msg.data["eventId"]
        try:
            await host.body.spawn()
            if case != "idle":
                host._event(msg)
            intent = Intent(id="answer", agent=host.role.id, goal=IDLE_GOAL if case == "idle" else DIALOGUE_GOAL,
                            source_events=list(host.pending_dialogue))
            ctx = PlanContext(snapshot=await host.body.snapshot(), capabilities=host.body.capabilities())
            if case in ("model_action", "model_command"):
                with pytest.raises(ValueError, match="invalid_dialogue_reply"):
                    await host._plan(intent, ctx)
                assert not world.writes
                return
            steps = await host._plan(intent, ctx)
            expected = case in ("answer", "not_delegated", "silent", "late")
            if not expected:
                assert steps == [] and not world.writes
                assert not host.journal.handled(MAID, key)
                assert len(calls) == int(case in ("new_generation", "new_trip", "reviewed_during_reply",
                                                 "operator_hold", "new_order"))
                return
            silent = case in ("silent", "late")
            assert len(calls) == 1
            assert [x.tool for x in steps] == ([] if silent else ["body:chat"]) + ["body:native:ack"]
            assert steps[-1].args == {"eventId": key}
            for i, step in enumerate(steps):
                action = step.action("held-travel-%s" % i)
                host.journal.begin(MAID, action, [key])
                receipt = await host.body.act(action)
                host.journal.settle(MAID, receipt)
                assert receipt.status == "completed"
            assert host.journal.handled(MAID, key)
            assert host.journal.acknowledged(MAID, key)
            host.next_travel_reply = 0
            assert await host._plan(intent, ctx) == [] and len(calls) == 1
            assert [x["action"] for x in world.writes] == ([] if silent else ["speak"]) + ["ack"]
            assert expedition["pendingTravelRequestId"] == TRIP
        finally:
            await host.close()
            await model.close()
    asyncio.run(exercise())
