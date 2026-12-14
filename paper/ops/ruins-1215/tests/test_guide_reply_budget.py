"""Isolated owner guide regression. No native bridge, real IDs, account data or network."""
from datetime import timedelta
from uuid import uuid4

import asyncio
import json
import pytest
from simbody import SimBody
from agent_mc_harness import npc
from agent_mc_harness.guide_roles import parse_guide_roster
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import ActionSupport, BodySnapshot, BodyEvent, Capabilities, LifecycleCaps, NativeAction, utcnow
from agent_mc_harness.runtime import Intent, PlanContext

class Model:
    def __init__(self, answer):
        self.answer = answer
        self.calls = 0

    async def request(self, route, payload, timeout):
        self.calls += 1
        if isinstance(self.answer, Exception):
            raise self.answer
        return {"choices": [{"message": {"content": json.dumps(self.answer)}}]}


class Body(SimBody):
    async def snapshot(self):
        return self.latest


@pytest.fixture
def host_pair(tmp_path):
    owner, maid = map(str, (uuid4(), uuid4()))
    row = dict(ownerId=owner, maidId=maid, name="测试伙伴", confirmed=True)
    role = next(iter(parse_guide_roster(
        {"protocol": "qiandengji-maid-body/v1", "guides": [row]}, "fixture", {"model": "fixture"}).values()))
    raw = dict(nativeGuardDelegated=True, canMove=True, passenger=False, sitting=False, homeMode=False,
               taskId="touhou_little_maid:idle", ownerDistance=3, companion={"enabled": False, "state": "disabled"},
               follow={"active": True, "temporaryWait": False},
               guideCompanion=dict(source="native_player_guide", ownerId=owner, maidId=maid,
                                   ready=True, following=True, guardDelegated=True, state="following_ready"),
               ownerOnboarding={"hasStarterKit": False})
    caps = Capabilities(kind="maid", transport="fixture", actions={"chat": ActionSupport(native="speak")},
                        perception="poll", lifecycle=LifecycleCaps(spawn="attach", reconnect=True, destroy="detach"),
                        native_actions=[NativeAction(name="guard")])
    context = PlanContext(capabilities=caps, snapshot=BodySnapshot(
        life_state="alive", position={"x": 0, "y": 70, "z": 0}, dimension="minecraft:overworld", raw=raw))
    model = Model({"steps": [{"tool": "body:chat", "args": {"text": "桥下的灯还亮着。"}}]})
    journal = ActionJournal(tmp_path / "test.db")
    body = Body(body_id=maid)
    body.latest = context.snapshot.model_copy(deep=True)
    host = npc.NpcHost(role, body, npc.NpcPlanner(role, model), None, journal)
    try:
        yield host, context, model
    finally:
        journal.close()


def source(host, key="original", text="说说那座桥的故事", age=0, **updates):
    maid = str(host.role.body_id)
    data = dict(eventId=key, serverAttributed=True, speakerId=str(host.role.native_owner_id), maidId=maid,
                recipientId=maid, deliveryScope="addressed", channel="chat",
                receivedAt=(utcnow() - timedelta(seconds=age)).isoformat())
    event = BodyEvent(kind="dialogue", body_id=maid, body_kind="maid", text=text, data={**data, **updates})
    host._event(event)
    return Intent(id="test-"+key, agent=host.role.id, goal=npc.DIALOGUE_GOAL, state="active", source_events=[key])


@pytest.mark.parametrize("channel", ["chat", "voice"])
def test_quick_fact_rechecked_before_reply_and_ack(host_pair, channel):
    host, context, model = host_pair
    host.body.latest.raw["ownerOnboarding"]["hasStarterKit"] = True
    steps = asyncio.run(host._plan(source(host, text="测试伙伴，新兵包在哪领？", channel=channel), context))
    assert model.calls == 0
    assert [s.tool for s in steps] == ["body:chat", "body:native:ack"]
    assert "领过" in steps[0].args["text"]
    assert steps[1].args == {"eventId": "original"}


@pytest.mark.parametrize("text", ["你想不想一起吃点东西？", "附近有什么怪？先带我去找宝藏", "跟我来，顺便告诉我下一步"])
def test_social_and_mixed_requests_reach_planner(host_pair, text):
    host, context, model = host_pair
    context.snapshot.raw["ownerOnboarding"]["scene"] = {"nearbyHostilesCount": 0}
    steps = asyncio.run(host._plan(source(host, text=text), context))
    assert model.calls == 1
    assert steps[0].args["text"] == "桥下的灯还亮着。"


def test_bad_optional_life_does_not_erase_reviewed_chat(host_pair):
    host, context, model = host_pair
    model.answer["life"] = {"goal": "should not persist", "unapproved": 1}
    steps = asyncio.run(host._plan(source(host), context))
    assert model.calls == 1
    assert [s.tool for s in steps] == ["body:chat", "body:native:ack"]
    assert steps[0].args["text"] == "桥下的灯还亮着。"
    assert context.proposed_life is None
    assert host.planner.last_route["discardedMetadata"] == "life_proposal_unknown_fields"


@pytest.mark.parametrize("bad", ["foreign_field", "agenda", "actions", "unknown"])
def test_other_validation_errors_remain_closed(host_pair, bad):
    host, context, model = host_pair
    model.answer["life"] = {"unknown": 1}
    if bad == "foreign_field":
        model.answer["steps"][0]["args"]["ownerId"] = str(uuid4())
    elif bad == "agenda":
        model.answer["agenda"] = [{"goal": "unauthorized"}]
    elif bad == "actions":
        model.answer["steps"].append({"tool": "body:chat", "args": {"text": "other"}})
    else:
        model.answer["unknown"] = 1
    steps = asyncio.run(host._plan(source(host), context))
    assert [s.tool for s in steps] == ["body:chat", "body:native:ack"]
    assert steps[0].args["text"] == npc.GUIDE_NO_ANSWER
    assert context.proposed_life is context.proposed_agenda is None


def test_nearby_binding_still_matters(host_pair):
    host, context, model = host_pair
    host.body.latest.raw["ownerDistance"] = 24.01
    steps = asyncio.run(host._plan(source(host, text="新兵包在哪领？"), context))
    assert model.calls == 0
    assert [s.tool for s in steps] == ["body:native:ack"]


def test_expired_guide_question_not_replayed(host_pair):
    host, context, model = host_pair
    steps = asyncio.run(host._plan(source(host, text="新兵包在哪领？", age=48), context))
    assert model.calls == 0
    assert [s.tool for s in steps] == ["body:native:ack"]


def test_budget_cancels_slow_paw_and_uses_normal_model_once(host_pair, monkeypatch):
    host, context, model = host_pair
    cancelled = []
    class Slow:
        async def request(self, *args):
            try:
                await asyncio.sleep(10)
            finally:
                cancelled.append(1)
    host.planner.paw_decisions = Slow()
    monkeypatch.setattr(npc, "GUIDE_PRIMARY_SLICE_SECONDS", .03)
    steps = asyncio.run(asyncio.wait_for(host._plan(source(host), context), 2))
    assert model.calls == 1 and cancelled == [1]
    assert steps[0].args["text"] == "桥下的灯还亮着。"
    assert [s.tool for s in steps] == ["body:chat", "body:native:ack"]
    assert host.planner.last_decision_timings["plan"]["primaryError"] == "TimeoutError"


def test_repeat_generic_drops_only_the_duplicate_and_acknowledges_original(host_pair, caplog):
    host, context, model = host_pair
    model.answer = RuntimeError("private-data-redaction-test")
    first = asyncio.run(host._plan(source(host), context))
    assert first[0].args["text"] == npc.GUIDE_NO_ANSWER
    assert "private-data-redaction-test" not in caplog.text
    assert "ref="+npc.correlation_hash("original") in caplog.text
    assert "code=RuntimeError" in caplog.text
    second = asyncio.run(host._plan(source(host, key="second"), context))
    assert [s.tool for s in second] == ["body:native:ack"]
    assert second[0].args["eventId"] == "second"
    third = asyncio.run(host._plan(source(host, key="third", text="新兵包在哪领？"), context))
    assert [s.tool for s in third] == ["body:chat", "body:native:ack"]
    assert "新兵" in third[0].args["text"] or "启程" in third[0].args["text"]
