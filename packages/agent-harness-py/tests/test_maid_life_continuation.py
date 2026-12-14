"""Replay the server NPC's own timer, planner, native bridge and action journal."""
import hashlib
import json
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from test_maid_social_planning import VisiblePlayers
from test_native_maid import MAID, OTHER, OWNER, make
from test_server_npc import role

from agent_mc_harness import npc
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.life_loop import validate_proposal
from agent_mc_harness.models import ActionReceipt, BodyAction
from agent_mc_harness.npc import IDLE_GOAL, NpcHost, NpcPlanner
from agent_mc_harness.runtime import Intent, PlanContext

WORLD_UUID = "11111111-1111-4111-8111-111111111111"
MEET = {"goal": "Meet the visitor", "phase": "approaching", "reviewAfterSeconds": 30}
COMPLETED = {**MEET, "status": "completed", "successEvidence": "Observed the visitor at the meeting point"}


class NativeScene(VisiblePlayers):
    def __init__(self):
        super().__init__()
        self.change = {}

    def __call__(self, request):
        response = super().__call__(request)
        if json.loads(request.content).get("arguments", {}).get("action") != "context":
            return response
        envelope = response.json()
        content = envelope["result"]["content"][0]
        reply = json.loads(content["text"])
        reply["data"].update(loaded=True, physicalController="native_body", schedule="ALL", activity="idle",
                             generationSha256=hashlib.sha256(self.generation.encode()).hexdigest(),
                             sampledAt=datetime.now(UTC).isoformat(), workPending=False, worldUuid=WORLD_UUID,
                             worldKey=self.dimension, dimensionType="minecraft:overworld", instanceId=None)
        reply["data"].update(self.change)
        content["text"] = json.dumps(reply)
        return httpx.Response(response.status_code, json=envelope)


class Decisions:
    def __init__(self, decide):
        self.turns = []
        self.decide = decide

    async def request(self, route, payload, timeout):
        facts = json.loads(payload["messages"][1]["content"])
        self.turns.append(facts)
        choice = self.decide(facts)
        return {"id": "fixture", "choices": [{"message": {"content": json.dumps(choice)}}]}


@asynccontextmanager
async def session(tmp_path, decide, *, continuous=True, prior=COMPLETED):
    world = NativeScene()
    actor = role(id="resident", body_kind="maid", body_id=MAID, character_id=MAID, owner_id=OWNER,
                 autonomy_mode="native_first", activity_review_seconds=90, interval_seconds=45,
                 allowed_tools=["body:move", "body:observe"])
    body = make(world, scope=actor.scope("qa-server"))
    body.world_key = None  # Production server binds to the body; the actual world comes from native context.
    model = Decisions(decide)
    planner = NpcPlanner(actor, model)
    host = NpcHost(actor, body, planner, None, ActionJournal(tmp_path / "actions.sqlite"), continuous_life=continuous)
    host.runtime.step_timeout = 0  # Read back the original fixture receipt immediately.
    try:
        await body.spawn()
        if prior:
            host.life_loop.apply(actor, validate_proposal(actor, prior), now=time.time() - 300)
        yield host, world, model.turns
    finally:
        await host.close()


async def tick(host):
    # Run exactly one normal scheduler iteration, then drain what the actor chose.
    # No injected intent, desktop wake, chat, action or extra planner.
    host.wake.wait = AsyncMock(side_effect=StopAsyncIteration)
    with pytest.raises(StopAsyncIteration):
        await host._actor_loop(host.body.identity())
    queued = [i for i in host.runtime.intents.values() if i.state == "queued"]
    for intent in queued:
        assert not intent.source_events and not intent.desktop_request_id
        await host.runtime.run_intent(intent)
        assert intent.state == "completed", intent.reason


def test_unprompted_meeting_review_then_independent_activity(run, tmp_path, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(npc, "time", SimpleNamespace(time=time.time, monotonic=lambda: clock[0]))

    def decide(facts):
        assert not facts["currentDialogue"]
        selection = facts["maidCompanions"]
        if "idleWork" not in facts:
            return {"steps": [], "companion": {"mode": "approach", "targetUuid": OTHER}}
        assert facts["idleWork"]["bodyReady"] is True
        assert not selection["selection"]
        assert facts["recentBodyResults"][0]["status"] == "completed"
        assert next(row for row in selection["characters"] if row["uuid"] == OTHER)["distance"] == 0
        if facts["life"]["state"]["status"] == "active":
            assert selection["status"] == "arrived"
            return {"steps": [], "life": COMPLETED}
        point = next(row for row in selection["characters"] if row["uuid"] == OWNER)["position"]
        return {"life": {"goal": "Check in with my owner", "successEvidence": "Within conversation range"},
                "steps": [{"tool": "body:move", "args": point}]}

    async def replay():
        async with session(tmp_path, decide, prior=MEET) as (host, world, turns):
            host.planner.next_native_review = 0  # Initial review of the standing promise is already due.
            await tick(host)
            assert world.position["x"] == 16 and len(world.writes) == 1
            clock[0] += 60
            await tick(host)
            assert host.life_loop.load(MAID, "maid").status == "completed"
            assert len(turns) == 2 and len(world.writes) == 1
            clock[0] += 20
            await tick(host)
            assert len(turns) == 2  # Same observation is not another wake.
            clock[0] += 180
            await tick(host)
            assert host.life_loop.load(MAID, "maid").goal == "Check in with my owner"
            assert len(turns) == 3 and (await host.body.snapshot()).position["x"] == 6
            assert [w["action"] for w in world.writes] == ["walk", "walk"]
            assert len({w["requestId"] for w in world.writes}) == 2
            for write in world.writes:
                result = host.journal.receipt(MAID, write["requestId"])
                assert result.terminal and result.status == "completed"
            assert not host.journal.unresolved(MAID)

    run(replay())


async def ordinary_turn(host):
    context = PlanContext(snapshot=await host.body.snapshot(), capabilities=host.body.capabilities())
    return await host._plan(Intent(id="routine", goal=IDLE_GOAL, agent=host.role.id), context)


def test_resume_requires_the_exact_current_native_sample(run, tmp_path):
    async def check():
        async with session(tmp_path, lambda _: {"steps": []}) as (host, world, turns):
            now = datetime.now(UTC)
            for change in [
                {"workPending": value} for value in (True, None, "false", 0)
            ] + [
                {"loaded": False}, {"worldKey": None}, {"worldUuid": ""}, {"worldKey": "minecraft:aincrad"},
                {"generationSha256": "0" * 64}, {"physicalController": "other"}, {"sampledAt": "invalid"},
                {"sampledAt": (now + timedelta(seconds=10)).isoformat()},
                {"sampledAt": (now - timedelta(seconds=20)).isoformat()},
                {"follow": {"temporaryWait": True}}, {"socialNavigationTargetUuid": OTHER}, {"activity": "rest"},
                {"resident": {"loaded": True, "activeRequest": "still-working"}},
            ]:
                world.change = change
                assert await ordinary_turn(host) == [] and not turns, change
            world.change = {}
            await ordinary_turn(host)
            await ordinary_turn(host)
            assert len(turns) == 1 and not world.writes

    run(check())


def test_native_adapter_retains_original_work_evidence_and_binds_the_generation(run, tmp_path):
    async def check():
        async with session(tmp_path, lambda _: {"steps": []}) as (host, world, _turns):
            observed = datetime.now(UTC) - timedelta(seconds=3)
            world.change["sampledAt"] = observed.isoformat()
            snapshot = await host.body.snapshot()
            identity = host.body.identity()
            assert identity.generation == world.generation == host.body.bridge.generation
            assert snapshot.raw["workPending"] is False
            assert snapshot.raw["worldKey"] == snapshot.dimension == world.dimension
            assert snapshot.raw["worldUuid"] == WORLD_UUID and snapshot.raw["instanceId"] is None
            assert snapshot.raw["generationSha256"] == hashlib.sha256(identity.generation.encode()).hexdigest()
            assert snapshot.raw["sampledAt"] == world.change["sampledAt"]
            assert npc.maid_idle_sample(host.role, host.body, snapshot)[1] == int(observed.timestamp() * 1000)
            for field in ("maidId", "ownerId", "workPending", "worldKey", "generationSha256", "sampledAt"):
                raw = snapshot.raw.copy()
                raw.pop(field)
                assert npc.maid_idle_sample(host.role, host.body, snapshot.model_copy(update={"raw": raw})) is None
            identity.world.world_key = "minecraft:another"
            assert npc.maid_idle_sample(host.role, host.body, snapshot) is None

    run(check())


def test_arrival_alone_cannot_replace_an_ongoing_promise_or_start_an_action(run, tmp_path):
    async def check():
        escort = {"goal": "Stay with the visitor", "phase": "accompanying"}
        other = {"life": {"goal": "Go exploring"}, "steps": [{"tool": "body:move", "args": {"x": 7, "y": 65, "z": 4}}]}
        async with session(tmp_path, lambda _: other, prior=escort) as (host, world, turns):
            assert host.companions.choose("approach", OWNER, await host.body.snapshot())
            assert host.companions.status == "arrived"
            await tick(host)
            assert len(turns) == 1 and not world.writes
            assert "Review the existing commitment" in turns[0]["goal"]
            state = host.life_loop.load(MAID, "maid")
            assert state.status == "active" and state.goal == escort["goal"]

    run(check())


@pytest.mark.parametrize("case", ["one_shot", "invalid_flag", "paused", "maintenance", "unknown", "agenda", "following", "queued"])
def test_no_idle_permission_while_occupied_or_stopped(run, tmp_path, case):
    async def check():
        continuous = {"one_shot": False, "invalid_flag": "true"}.get(case, True)
        async with session(tmp_path, lambda _: {"steps": []}, continuous=continuous) as (host, world, turns):
            if case == "paused":
                host.life_loop.apply(host.role, validate_proposal(host.role, MEET | {"status": "paused"}))
            elif case == "maintenance":
                host.pausing = True
            elif case == "unknown":
                host.journal.begin(MAID, BodyAction(verb="move", request_id="original-walk"))
            elif case == "agenda":
                now = time.time()
                host.journal.save_agenda(MAID, [{"startsAt": now + 90, "endsAt": now + 180, "goal": "Escort"}], now)
            elif case == "following":
                assert host.companions.choose("follow", OWNER, await host.body.snapshot())
            elif case == "queued":
                host.runtime.submit_intent("Other commitment")
            assert await ordinary_turn(host) == []
            assert not turns and not world.writes

    run(check())


@pytest.mark.parametrize("change", ["busy", "world", "world_uuid", "instance", "generation", "pause", "new_order"])
def test_result_loses_authority_if_conditions_change_during_thought(run, tmp_path, change):
    async def check():
        def decide(_facts):
            if change == "busy":
                world.change["workPending"] = True
            elif change == "world":
                world.dimension = "minecraft:aincrad"  # Same dimension type.
            elif change == "world_uuid":
                world.change["worldUuid"] = "22222222-2222-4222-8222-222222222222"
            elif change == "instance":
                world.change["instanceId"] = "new-instance"
            elif change == "generation":
                world.change["generationSha256"] = "1" * 64
            elif change == "pause":
                host.pausing = True
            elif change == "new_order":
                host.desktop_request_id = "fresh-event"
            return {"life": {"goal": "Check supplies"}, "steps": [{"tool": "body:move", "args": {"x": 6, "y": 65, "z": 4}}]}

        async with session(tmp_path, decide) as (host, world, turns):
            await tick(host)
            assert len(turns) == 1 and not world.writes
            assert host.life_loop.load(MAID, "maid").status == "completed"

    run(check())


@pytest.mark.parametrize("status", ["completed", "paused"])
def test_late_failed_receipt_does_not_reopen_a_commitment(run, tmp_path, status):
    async def check():
        async with session(tmp_path, lambda _: {"steps": []}, prior=COMPLETED | {"status": status}) as (host, _, _turns):
            action = BodyAction(verb="move", request_id="earlier-walk")
            host.journal.begin(MAID, action)
            host.journal.settle(MAID, ActionReceipt(request_id="earlier-walk", verb="move", status="failed", terminal=True))
            await tick(host)
            assert host.life_loop.load(MAID, "maid").status == status

    run(check())
