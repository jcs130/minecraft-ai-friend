"""Native expedition recovery yields to maintenance and player instructions."""

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest

from agent_mc_harness import npc


RESUME = ["body:native:guard", "body:follow"]
SCHEDULER_CASES = ("scheduler_idle", "scheduler_addressed", "scheduler_ambient", "scheduler_desktop")


def dialogue_event(role, event_id, *, addressed):
    from agent_mc_harness.models import BodyEvent, utcnow

    now = utcnow().isoformat()
    return BodyEvent(
        kind="dialogue", body_kind="maid", body_id=str(role.body_id), text="Synthetic expedition dialogue.",
        data={"eventId": event_id, "speakerId": str(uuid4()), "serverAttributed": True,
              "maidId": str(role.body_id), "recipientId": str(role.body_id) if addressed else None,
              "deliveryScope": "addressed" if addressed else "nearby", "channel": "chat",
              "receivedAt": now, "occurredAt": now},
    )


async def scheduler_case(npc, host, body, case):
    class IntentObserved(Exception):
        pass

    host._observe = body.snapshot
    if case == "scheduler_desktop":
        host.desktop_request_id = "synthetic-desktop-request"
    elif case != "scheduler_idle":
        event = dialogue_event(host.role, case, addressed=case == "scheduler_addressed")
        assert npc.addressed_dialogue(event, str(host.role.body_id), (host.role.name, host.role.id)) == (
            case == "scheduler_addressed"
        )
        host._event(event)
        assert case in host.pending_dialogue

    result = {}

    def record_submission(goal, *, agent, steps=()):
        assert agent == host.role.id
        goals = {npc.DIALOGUE_GOAL: "dialogue", npc.DESKTOP_GOAL: "desktop", npc.IDLE_GOAL: "idle"}
        result.update(goal=goals.get(goal, "native"), actions=[step["tool"] for step in steps],
                      dialogue_pending=case in host.pending_dialogue)
        raise IntentObserved

    host.runtime.submit_intent = record_submission
    try:
        identity = SimpleNamespace(body_id=str(host.role.body_id))
        await asyncio.wait_for(host._actor_loop(identity), timeout=2)
    except IntentObserved:
        return result
    raise AssertionError(f"No intent selected for {case}")


async def plan_case(npc, directory, case):
    from agent_mc_harness.journal import ActionJournal
    from agent_mc_harness.models import ActionSupport, BodySnapshot, Capabilities, LifecycleCaps, NativeAction
    from agent_mc_harness.runtime import Intent, PlanContext

    leader = str(uuid4())
    role = npc.NpcRole(
        id="qa_expedition", name="Synthetic companion", character_id=uuid4(), body_id=uuid4(), owner_id=uuid4(),
        body_kind="maid", provider="tokenplan", model="synthetic-only", persona="Synthetic test role.",
        default_native_guard=True, expedition_wait_seconds=180, activity_review_seconds=90,
        allowed_tools=["body:observe", "body:move", "body:follow", "body:native:guard"],
    )
    capabilities = Capabilities(
        kind="maid", transport="fixture", actions={"follow": ActionSupport(native="follow")},
        native_actions=[NativeAction(name="guard")],
        lifecycle=LifecycleCaps(spawn="attach", reconnect=True, destroy="detach"), perception="poll",
    )
    snapshot = BodySnapshot(
        life_state="alive", dimension="minecraft:overworld", health=30, max_health=30,
        position={"x": 3, "y": 64, "z": 8},
        raw={
            "nativeGuardDelegated": False, "nativeGuardAvailable": True, "canMove": True,
            "taskId": "touhou_little_maid:idle", "passenger": False, "sitting": False, "homeMode": True,
            "follow": {"temporaryWait": False},
            "resident": {"loaded": True, "expedition": {
                "leaderId": leader, "leaderDimension": "minecraft:overworld", "state": "not_delegated",
            }},
        },
    )
    latest = snapshot.model_copy(deep=True)
    if case == "fresh_danger":
        latest.health = 8

    class SyntheticBody:
        def subscribe(self, _listener):
            return lambda: None

        async def snapshot(self):
            return latest.model_copy(deep=True)

        def health(self):
            return SimpleNamespace(connected=True, lifecycle="ready")

        def capabilities(self):
            return capabilities

        async def execute(self, *_args, **_kwargs):
            raise AssertionError("The regression must never execute a body action")

    body = SyntheticBody()
    journal = ActionJournal(directory / f"{case}.sqlite")
    planner_calls = 0

    async def choose(_intent, context):
        nonlocal planner_calls
        planner_calls += 1
        context.companion_choice = {"mode": "follow", "targetUuid": leader, "travel": "auto"}
        if case == "pause_mid_plan":
            host.pausing = True
        elif case == "late_addressed_order":
            event = dialogue_event(role, "late-addressed-order", addressed=True)
            assert npc.addressed_dialogue(event, str(role.body_id), (role.name, role.id))
            host._event(event)
            assert "late-addressed-order" in host.pending_dialogue
        elif case == "late_desktop_order":
            host.desktop_request_id = "new-desktop-order"
        return []

    host = npc.NpcHost(role, body, choose, None, journal)
    host.pausing = case == "already_paused"
    try:
        if case in SCHEDULER_CASES:
            return await scheduler_case(npc, host, body, case)
        intent = Intent(id=f"expedition-test-{case}", agent=role.id, goal=npc.IDLE_GOAL, state="active")
        steps = await host._plan(intent, PlanContext(snapshot=snapshot, capabilities=capabilities))
        return {
            "actions": [step.tool for step in steps or []],
            "planner_calls": planner_calls,
            "addressed_order_pending": "late-addressed-order" in host.pending_dialogue,
            "desktop_order_pending": host.desktop_request_id == "new-desktop-order",
        }
    finally:
        host.unsubscribe()
        journal.close()


@pytest.mark.parametrize("case, actions, calls", [
    ("normal", RESUME, 1),
    ("already_paused", [], 0),
    ("pause_mid_plan", [], 1),
    ("late_addressed_order", [], 1),
    ("late_desktop_order", [], 1),
    ("fresh_danger", [], 1),
])
def test_native_expedition_follows_only_when_no_new_order_or_pause(tmp_path, case, actions, calls):
    result = asyncio.run(plan_case(npc, tmp_path, case))
    assert result["actions"] == actions
    assert result["planner_calls"] == calls
    assert result["addressed_order_pending"] is (case == "late_addressed_order")
    assert result["desktop_order_pending"] is (case == "late_desktop_order")


@pytest.mark.parametrize("case, goal, actions, dialogue_pending", [
    ("scheduler_idle", "native", RESUME, False),
    ("scheduler_addressed", "dialogue", [], True),
    ("scheduler_ambient", "dialogue", [], True),
    ("scheduler_desktop", "desktop", [], False),
])
def test_actor_schedules_dialogue_and_desktop_before_expedition_recovery(tmp_path, case, goal, actions, dialogue_pending):
    assert asyncio.run(plan_case(npc, tmp_path, case)) == {
        "goal": goal, "actions": actions, "dialogue_pending": dialogue_pending,
    }
