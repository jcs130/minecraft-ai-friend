"""Free body after a completed rendezvous, with its expedition objective still active."""
import asyncio
from datetime import timedelta
import hashlib
import time
from uuid import uuid4

import pytest

from agent_mc_harness import npc
from agent_mc_harness.bridges import NativeMaidBridge
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.life_loop import LifeProposal
from agent_mc_harness.models import BodyIdentity, BodySnapshot, Capabilities, LifecycleCaps, NativeAction, WorldRef, utcnow
from agent_mc_harness.runtime import Intent, PlanContext
from simbody import SimBody


class Resident(SimBody):
    kind = "maid"

    def __init__(self, role):
        super().__init__(body_id=str(role.body_id))
        self.role = role
        self.bridge = NativeMaidBridge("http://127.0.0.1:1/maid-body", "offline-fixture",
                                       maid_id=self.body_id, owner_id=str(role.owner_id), controller_id=str(uuid4()))
        self.bridge.generation = str(uuid4())
        self._set_state("ready")
        self.latest = None
        self.reads = 0

    def identity(self):
        return BodyIdentity(kind="maid", body_id=self.body_id, owner_id=str(self.role.owner_id),
                            world=WorldRef(server_id="sim"), scope=self.role.scope("sim"),
                            generation=self.bridge.generation)

    def capabilities(self):
        return Capabilities(kind="maid", transport="fixture", actions={}, native_actions=[NativeAction(name="guard")],
                            perception="poll", lifecycle=LifecycleCaps(spawn="attach", reconnect=True, destroy="release"))

    async def snapshot(self):
        self.reads += 1
        return self.latest


class EmptyModel:
    def __init__(self):
        self.calls = 0

    async def request(self, *args, **kwargs):
        self.calls += 1
        return {"choices": [{"message": {"content": '{"steps":[]}'}}]}


@pytest.fixture
def case(tmp_path):
    role = npc.NpcRole(id="cleric", name="治疗员", character_id=uuid4(), owner_id=uuid4(), body_id=uuid4(),
                       body_kind="maid", persona="随队治疗。", provider="codingplan", model="test",
                       allowed_tools=["body:observe", "body:native:guard", "body:move"], default_native_guard=True,
                       activity_review_seconds=90, expedition_wait_seconds=180, autonomy_mode="native_first")
    body = Resident(role)
    model = EmptyModel()
    journal = ActionJournal(tmp_path / "actions.sqlite3")
    host = npc.NpcHost(role, body, npc.NpcPlanner(role, model), None, journal, continuous_life=True)
    world = "minecraft:overworld"
    leader = str(uuid4())
    task = "touhou_little_maid:idle"
    raw = dict(maidId=body.body_id, ownerId=str(role.owner_id), worldKey=world, worldUuid=str(uuid4()),
               dimension=world, loaded=True, lifeState="alive", physicalController="native_body",
               sampledAt=utcnow().isoformat(), generationSha256=hashlib.sha256(body.bridge.generation.encode()).hexdigest(),
               workPending=False, nativeGuardDelegated=False, nativeGuardAvailable=True,
               canMove=True, taskId=task, follow=dict(temporaryWait=False), socialWalkAvailable=True,
               socialNavigationTargetUuid="", sitting=False, homeMode=False, passenger=False,
               resident=dict(loaded=True, leased=False, downed=False, sleeping=False, thinking=False,
                             maidId=body.body_id, activeRequest="none", task=task, dimension=world,
                             combat=dict(enabled=True), expedition=dict(leaderId=leader, state="not_delegated",
                                                                      leaderDimension="minecraft:aincrad")))
    context = PlanContext(snapshot=BodySnapshot(life_state="alive", position={"x": 1, "y": 2, "z": 3},
                                               dimension=world, raw=raw, health=20, max_health=20),
                          capabilities=body.capabilities(), activity_review={"activity": "free"})
    body.latest = context.snapshot.model_copy(deep=True)
    intent = Intent(id="quiet-turn", agent=role.id, goal=npc.IDLE_GOAL, state="active")
    proposal = LifeProposal(status="active", goal="继续远征", phase="waiting_dimension_separated", review_after_seconds=90)
    host.life_loop.apply(role, proposal, now=time.time()-180)
    try:
        yield host, context, intent, model
    finally:
        journal.close()


def test_free_after_travel_resumes_guard_without_replacing_goal(case):
    host, context, intent, model = case
    steps = asyncio.run(host._plan(intent, context))
    assert [s.tool for s in steps] == ["body:native:guard"]
    assert not steps[0].args and model.calls == 0 and host.body.reads >= 1
    assert not host.body.acts
    assert host.life_loop.load(str(host.role.character_id), "maid").phase == "waiting_dimension_separated"
    assert host.planner.last_route["reason"] == "resume_expedition_guard"
    assert host.planner.next_guard_restore > time.monotonic()


def guard_sample(case):
    host, context, intent, _ = case
    state = host.life_loop.load(str(host.role.character_id), "maid")
    return host._expedition_guard_sample(intent, context, state)


@pytest.mark.parametrize("path,value", [
    ("nativeGuardAvailable", False), ("nativeGuardAvailable", None), ("nativeGuardDelegated", True),
    ("workPending", True), ("workPending", None), ("sitting", True), ("homeMode", True),
    ("passenger", True), ("canMove", False), ("follow.temporaryWait", True),
    ("socialNavigationTargetUuid", str(uuid4())), ("socialWalkAvailable", False),
    ("resident.activeRequest", str(uuid4())), ("resident.recovery", "unknown"),
    ("resident.task", "touhou_little_maid:fishing"), ("resident.loaded", False),
    ("resident.combat.enabled", False), ("resident.combat.targetId", str(uuid4())),
    ("resident.thinking", True), ("resident.leased", True), ("resident.sleeping", True),
    ("resident.expedition.state", "inspect_original_travel"), ("resident.expedition.leaderDimension", None),
    ("resident.expedition.leaderId", None), ("resident.expedition.pendingTravelRequestId", str(uuid4())),
    ("generationSha256", "x"), ("ownerId", str(uuid4())), ("resident.maidId", str(uuid4())),
    ("worldKey", "minecraft:the_nether"), ("resident.dimension", "minecraft:the_nether"),
    ("sampledAt", (utcnow()-timedelta(minutes=3)).isoformat()),
])
def test_unknown_or_busy_body_preserves_control(case, path, value):
    _, context, _, _ = case
    raw = context.snapshot.raw
    for key in path.split(".")[:-1]:
        raw = raw[key]
    if value is None:
        raw.pop(path.split(".")[-1])
    else:
        raw[path.split(".")[-1]] = value
    assert guard_sample(case) is None


@pytest.mark.parametrize("reason", [
    "stopped", "offline", "wrong_mode", "no_authority", "existing_goal", "awaiting_receipt",
    "agenda", "meeting", "active_social", "dialogue", "maintenance", "safety", "before_deadline",
    "cooldown", "desktop", "new_message", "other_intent", "moving", "danger", "idle_without_capability",
])
def test_host_stays_out_of_explicit_orders_and_unresolved_work(case, reason):
    host, context, intent, _ = case
    if reason == "stopped":
        host.body.bridge.stopping.set()
    elif reason == "offline":
        host.body._set_state("detached")
    elif reason == "wrong_mode":
        host.continuous_life = False
    elif reason == "no_authority":
        host.role.default_native_guard = False
    elif reason == "existing_goal":
        host.life_loop.apply(host.role, LifeProposal(status="paused", goal="停下"), now=time.time()-500)
    elif reason == "awaiting_receipt":
        host.journal.begin(host.body.body_id, npc.Step(tool="body:native:guard").action("prior"))
    elif reason == "agenda":
        host.journal.save_agenda(str(host.role.character_id), [{"goal":"集合", "startsAt":time.time()-2,
                                                               "endsAt":time.time()+100}], time.time())
    elif reason == "meeting":
        host.companion_trip = intent
    elif reason == "active_social":
        context.maid_companions = {"selection":{"mode":"follow"}}
    elif reason == "dialogue":
        intent.source_events = ["social"]
    elif reason == "maintenance":
        host.pausing = True
    elif reason == "safety":
        host.pending_requests = [{"status":"unknown"}]
    elif reason == "before_deadline":
        host.life_loop.apply(host.role, LifeProposal(status="active", goal="检查木材"))
    elif reason == "cooldown":
        host.planner.next_guard_restore = time.monotonic()+20
    elif reason == "desktop":
        host.desktop_request_id = "open"
    elif reason == "new_message":
        host.pending_dialogue["new"] = object()
    elif reason == "other_intent":
        host.runtime.intents["other"] = intent.model_copy(update={"state":"queued"})
    elif reason == "moving":
        context.activity_review["activity"] = "working"
    elif reason == "danger":
        context.snapshot.health = 1
    elif reason == "idle_without_capability":
        context.capabilities.native_actions = []
    assert guard_sample(case) is None


@pytest.mark.parametrize("status", ["paused", "completed", "blocked", "waiting"])
def test_pause_completion_and_wait_cannot_restart_guard(case, status):
    host = case[0]
    host.life_loop.apply(host.role, LifeProposal(status=status, goal="保持当前安排"), now=time.time()-200)
    assert guard_sample(case) is None


@pytest.mark.parametrize("change", ["social", "generation", "work", "leader", "already_guarding", "stale", "offline"])
def test_recheck_before_native_dispatch(case, change):
    host, context, intent, model = case
    raw = host.body.latest.raw
    if change == "social":
        raw["socialNavigationTargetUuid"] = str(uuid4())
    elif change == "generation":
        raw["generationSha256"] = "other"
    elif change == "work":
        raw["workPending"] = True
    elif change == "leader":
        raw["resident"]["expedition"]["leaderId"] = str(uuid4())
    elif change == "already_guarding":
        raw["nativeGuardDelegated"] = True
    elif change == "stale":
        raw["sampledAt"] = (utcnow()-timedelta(seconds=2)).isoformat()
    elif change == "offline":
        raw["resident"]["expedition"].pop("leaderDimension")
    assert asyncio.run(host._plan(intent, context)) == []
    assert host.body.reads == 1 and model.calls == 0


def test_idle_natural_goal_in_leader_world_uses_same_dispatch(case):
    host, context, intent, model = case
    host.life_loop.apply(host.role, LifeProposal(status="idle", goal="观察"), now=time.time()-200)
    for sample in (context.snapshot, host.body.latest):
        sample.raw["resident"]["expedition"]["leaderDimension"] = sample.dimension
    steps = asyncio.run(host._plan(intent, context))
    assert [s.tool for s in steps] == ["body:native:guard"] and model.calls == 0
    assert guard_sample(case) is None


@pytest.mark.parametrize("unknown", [False, True])
def test_runtime_dispatches_once_and_preserves_uncertain_receipt(case, unknown):
    host, _, _, model = case
    if unknown:
        host.body.unknown.add("native")

    async def exercise():
        intent = host.runtime.submit_intent(npc.IDLE_GOAL, agent=host.role.id)
        await host.runtime.run_intent(intent)
        assert len(host.body.acts) == 1 and model.calls == 0
        sent = host.body.acts[0]
        assert sent.verb == "native" and sent.name == "guard" and not sent.args
        receipt = host.journal.receipt(host.body.body_id, sent.request_id)
        if unknown:
            assert intent.state == "paused"
            assert host.journal.unresolved(host.body.body_id)[0].request_id == sent.request_id
            host.planner.next_guard_restore = 0
            assert guard_sample(case) is None
        else:
            assert intent.state == "completed" and receipt.status == "completed"
            assert not host.journal.unresolved(host.body.body_id)
            host.body.latest.raw["nativeGuardDelegated"] = True
            host.planner.next_guard_restore = 0
            assert host._expedition_guard_sample(
                case[2], case[1].model_copy(update={"snapshot":host.body.latest}),
                host.life_loop.load(str(host.role.character_id), "maid")) is None
        assert len(host.body.acts) == 1
        await host.runtime.close()

    asyncio.run(exercise())
