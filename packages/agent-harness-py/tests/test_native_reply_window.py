"""Only synthetic direct operations, real NpcHost, HarnessRuntime and SQLite journal."""
import asyncio
import time
from datetime import UTC, datetime

import pytest
from test_npc_attention import body_for, wait_until
from test_server_npc import role

from agent_mc_harness import npc
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import BodyEvent
from agent_mc_harness.runtime import Intent, Step


def message(actor, operation="request1", age_ms=0, **changes):
    body, speaker = str(actor.body_id), str(actor.owner_id)
    received = datetime.fromtimestamp(time.time() - age_ms / 1000, UTC)
    data = dict(maidId=body, speakerId=speaker, listenerId=body, recipientId=body,
                deliveryScope="addressed", channel="chat", serverAttributed=True,
                receivedAt=received.isoformat(), eventId=f"{speaker}:{operation}")
    return BodyEvent(body_id=body, body_kind="maid", kind="dialogue", text="Synthetic question", data=data | changes)


def host_for(tmp_path, planner):
    actor = role(body_kind="maid")
    return npc.NpcHost(actor, body_for(actor), planner, None, ActionJournal(tmp_path / "ledger.sqlite"))


async def turn(host, event):
    await host.body.spawn()
    host._event(event)
    intent = Intent(id="sample", agent=host.role.id, goal=npc.DIALOGUE_GOAL, source_events=[event.data["eventId"]])
    await host.runtime.run_intent(intent)
    return intent


@pytest.mark.parametrize("changes", [
    {"listenerId": "elsewhere"}, {"recipientId": "elsewhere"}, {"maidId": "elsewhere"},
    {"channel": "voice"}, {"deliveryScope": "nearby"}, {"serverAttributed": False},
    {"eventId": "other:op"}, {"eventId": "qdvoice:other:group"}, {"speakerId": "nickname"},
])
def test_only_authenticated_bound_direct_operations_have_a_reply_clock(changes):
    actor = role(body_kind="maid")
    assert npc.native_chat_deadline(message(actor, **changes), str(actor.body_id)) is None


def test_native_milliseconds_and_iso_start_at_admission():
    actor = role(body_kind="maid")
    for stamp in (100_000, "1970-01-01T00:01:40Z"):
        assert npc.native_chat_deadline(message(actor, receivedAt=stamp), str(actor.body_id)) == 145_000
    for stamp in (None, True, "invalid", int(time.time() * 1000 + 100_000)):
        assert npc.native_chat_deadline(message(actor, receivedAt=stamp), str(actor.body_id)) == 0


@pytest.mark.parametrize("age", [45_001, 55_000, 124_000])
def test_queued_expiry_is_cleanup_only_even_after_restart(tmp_path, age):
    async def run():
        calls = []

        async def planner(intent, context):
            calls.append(intent.id)
            return [Step(tool="body:chat", args={"text": "stale"})]

        for first in (True, False):
            host = host_for(tmp_path, planner)
            event = message(host.role, age_ms=age)
            try:
                await turn(host, event)
                assert [a.name for a in host.body.acts] == (["ack"] if first else [])
                assert not calls and not host.journal.replied(event.body_id, event.data["eventId"])
            finally:
                await host.close()
    asyncio.run(run())


def test_real_queue_prioritizes_earlier_direct_once_over_named_nearby(tmp_path):
    async def run():
        calls = []

        async def planner(intent, context):
            calls.append(intent.source_events)
            step = Step(tool="body:chat", args={"text": "Synthetic answer"})
            return [step, step] if len(calls) == 1 else []

        host = host_for(tmp_path, planner)
        direct = message(host.role, age_ms=17_000)
        key = direct.data["eventId"]
        nearby = message(host.role, deliveryScope="nearby", age_ms=60_000,
                         eventId=f"qdvoice:{host.role.owner_id}:addressed_a_{host.role.body_id}")
        assert npc.addressed_dialogue(nearby, direct.body_id)
        host._event(nearby)
        host._event(direct)
        task = asyncio.create_task(host.run())
        try:
            await wait_until(lambda: host.journal.acknowledged(direct.body_id, key))
            assert calls[0] == [key]
            assert host.journal.replied(direct.body_id, key)
            assert [a.name or a.verb for a in host.body.acts][:2] == ["chat", "ack"]
            assert sum(a.verb == "chat" for a in host.body.acts) == 1
            assert host.body.acts[0].args == {"text": "Synthetic answer"}
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            await host.close()
    asyncio.run(run())


def test_silent_direct_ack_before_optional_observation(tmp_path):
    async def run():
        async def planner(intent, context):
            return [Step(tool="body:observe")]

        host = host_for(tmp_path, planner)
        event = message(host.role)
        try:
            await turn(host, event)
            assert [a.name or a.verb for a in host.body.acts] == ["ack", "observe"]
            assert not host.journal.replied(event.body_id, event.data["eventId"])
        finally:
            await host.close()
    asyncio.run(run())


def test_queue_delay_counts_against_planning_time_and_unblocks_next_message(tmp_path, monkeypatch):
    async def run():
        cancelled = asyncio.Event()

        async def planner(intent, context):
            if not cancelled.is_set():
                try:
                    await asyncio.sleep(5)
                finally:
                    cancelled.set()
            return [Step(tool="body:chat", args={"text": "Synthetic answer"})]

        host = host_for(tmp_path, planner)
        first, second = message(host.role, age_ms=17_000), message(host.role, "request2")
        monkeypatch.setattr(npc, "NATIVE_CHAT_WINDOW_MS", 22_200)
        try:
            await asyncio.wait_for(turn(host, first), timeout=1)
            assert cancelled.is_set()
            assert host.journal.acknowledged(first.body_id, first.data["eventId"])
            assert not host.journal.replied(first.body_id, first.data["eventId"])
            await turn(host, second)
            assert [a.name or a.verb for a in host.body.acts] == ["ack", "chat", "ack"]
            assert host.journal.replied(second.body_id, second.data["eventId"])
        finally:
            await host.close()
    asyncio.run(run())


def test_provider_timeout_is_not_a_silent_decision(tmp_path):
    async def run():
        async def planner(intent, context):
            raise TimeoutError("provider failed")

        host = host_for(tmp_path, planner)
        event = message(host.role)
        try:
            intent = await turn(host, event)
            assert intent.state == "failed" and not host.body.acts
            assert not host.journal.handled(event.body_id, event.data["eventId"])
        finally:
            await host.close()
    asyncio.run(run())


def test_failed_speech_is_not_repeated_or_recorded_as_delivered(tmp_path):
    async def run():
        calls = []

        async def planner(intent, context):
            calls.append(intent.id)
            return [Step(tool="body:chat", args={"text": "Synthetic reply"})]

        host = host_for(tmp_path, planner)
        event = message(host.role)
        host.body.fail.add("chat")
        try:
            assert (await turn(host, event)).state == "failed"
            assert not host.journal.replied(event.body_id, event.data["eventId"])
        finally:
            await host.close()

        restarted = host_for(tmp_path, planner)
        try:
            await turn(restarted, event)
            assert [a.name for a in restarted.body.acts] == ["ack"]
            assert len(calls) == 1
            assert not restarted.journal.replied(event.body_id, event.data["eventId"])
        finally:
            await restarted.close()
    asyncio.run(run())


def test_no_wall_clock_reset_or_reply_when_planner_returns_after_window(tmp_path, monkeypatch):
    async def run():
        clock = time.time

        async def planner(intent, context):
            monkeypatch.setattr(time, "time", lambda: clock() + 46)
            return [Step(tool="body:chat", args={"text": "late"})]

        host = host_for(tmp_path, planner)
        event = message(host.role)
        try:
            await turn(host, event)
            assert [a.name for a in host.body.acts] == ["ack"]
            assert not host.journal.replied(event.body_id, event.data["eventId"])
        finally:
            await host.close()
    asyncio.run(run())


@pytest.mark.parametrize("late", ["chat", "move"])
def test_expiration_during_previous_action_blocks_late_dispatch(tmp_path, monkeypatch, late):
    async def run():
        async def planner(intent, context):
            step = Step(tool="body:chat", args={"text": "late"}) if late == "chat" else Step(**walk())
            return [Step(tool="body:observe"), step]

        host = host_for(tmp_path, planner)
        event = message(host.role)
        original = host.body.act
        clock = time.time

        async def delayed(action):
            receipt = await original(action)
            monkeypatch.setattr(time, "time", lambda: clock() + 46)
            return receipt

        host.body.act = delayed
        try:
            await turn(host, event)
            assert [a.verb for a in host.body.acts] == ["observe"]
            assert not host.journal.replied(event.body_id, event.data["eventId"])
        finally:
            await host.close()
    asyncio.run(run())


def walk():
    return {"tool": "body:move", "args": {"x": 1, "y": 64, "z": 0}}


def test_one_real_inbox_event_cannot_reissue_a_completed_walk(tmp_path):
    async def run():
        calls = []

        async def planner(intent, context):
            calls.append(intent.source_events)
            return npc.reviewed_steps(host.role, context, [walk(), walk()])

        host = host_for(tmp_path, planner)
        event = message(host.role)
        key = event.data["eventId"]
        host._event(event)
        task = asyncio.create_task(host.run())
        try:
            await wait_until(lambda: host.journal.source_work_state(event.body_id, key) == "settled")
            host.wake.set()
            await wait_until(lambda: host.journal.acknowledged(event.body_id, key))
            assert calls == [[key], [key]]
            assert [a.name or a.verb for a in host.body.acts] == ["move", "ack"]
            assert not host.journal.replied(event.body_id, key)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            await host.close()
    asyncio.run(run())


@pytest.mark.parametrize("status", ["completed", "failed", "unknown"])
def test_work_survives_restart_and_only_the_original_receipt_allows_a_result_reply(tmp_path, status):
    async def run():
        calls = []

        async def planner(intent, context):
            calls.append(intent.source_events)
            if len(calls) == 1:
                return [Step(**walk())]
            return [Step(tool="body:chat", args={"text": "Synthetic result"})]

        host = host_for(tmp_path, planner)
        event = message(host.role)
        key = event.data["eventId"]
        if status == "failed":
            host.body.fail.add("move")
        if status == "unknown":
            host.body.unknown.add("move")
        try:
            await turn(host, event)
            request = host.body.acts[0].request_id
            assert host.journal.receipt(event.body_id, request).status == status
            assert not host.journal.acknowledged(event.body_id, key)
        finally:
            await host.close()

        recovered = host_for(tmp_path, planner)
        try:
            if status == "unknown":
                await turn(recovered, event)
                assert not recovered.body.acts and len(calls) == 1
                assert recovered.journal.source_work_state(event.body_id, key) == "pending"
                assert not recovered.journal.handled(event.body_id, key)
                recovered.journal.settle(event.body_id, recovered.body.receipt(request, "move", "completed"))
            assert recovered.journal.source_work_state(event.body_id, key) == "settled"
            assert recovered.journal.source_work_state("other", key) is None
            await turn(recovered, event)
            assert [a.name or a.verb for a in recovered.body.acts] == ["chat", "ack"]
            assert recovered.journal.replied(event.body_id, key)
        finally:
            await recovered.close()
    asyncio.run(run())


def test_a_new_request_may_walk_again_and_nearby_keeps_its_existing_policy(tmp_path):
    async def run():
        async def planner(intent, context):
            return [Step(**walk())]

        host = host_for(tmp_path, planner)
        try:
            for op in ("one", "two"):
                event = message(host.role, op)
                await turn(host, event)
                assert host.journal.source_work_state(event.body_id, event.data["eventId"]) == "settled"
            nearby = message(host.role, eventId="ambient", deliveryScope="nearby")
            await turn(host, nearby)
            assert host.journal.source_work_state(nearby.body_id, "ambient") is None
            assert [a.verb for a in host.body.acts] == ["move", "move", "move"]
        finally:
            await host.close()
    asyncio.run(run())


def test_native_queries_and_ack_are_not_physical_work():
    for tool in ("observe", "inventory", "chat", "native:ack", "native:adventure_query", "native:brain"):
        assert not npc._native_work(Step(tool=f"body:{tool}"))
    for tool in ("move", "native:task", "native:adventure_action", "native:brain"):
        assert npc._native_work(Step(tool=f"body:{tool}", args={"choice": "synthetic"}))
