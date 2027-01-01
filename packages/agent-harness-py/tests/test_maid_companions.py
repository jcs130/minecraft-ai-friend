import asyncio
import hashlib
import json
from datetime import timedelta

import httpx
import pytest

from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.maid_companions import MaidCompanions, parse_choice, walk_available
from agent_mc_harness.models import ActionReceipt, BodySnapshot, NativeAction, utcnow
from agent_mc_harness.npc import IDLE_GOAL, NpcHost, NpcPlanner
from agent_mc_harness.resident_turns import ResidentTurnsClient
from simbody import SimBody
from test_server_npc import role

OVERWORLD = "minecraft:overworld"
NETHER = "minecraft:the_nether"
ALICE = "cd861923-2f54-4dd2-8b8f-6cf10fbf9ece"
BOB = "8d6aa54b-98f7-4147-99d4-fe91ee8cd1fb"


def pos(x):
    return {"x": x, "y": 64, "z": 0}


def follow_step(**args):
    return {"tool": "body:follow", "args": args}


SPEECH = {"tool": "body:chat", "args": {"text": "过来啦！"}}


@pytest.mark.parametrize("mode,field", [("approach", "uuid"), ("follow", "targetUuid")])
def test_real_mixed_choice_echoes_only_produce_one_social_intention(mode, field):
    selection = {"mode": mode, "targetUuid": ALICE}
    plan = {"companion": selection, "steps": [SPEECH, follow_step(**{field: ALICE})]}
    assert parse_choice(plan, [{"uuid": ALICE}]) == selection
    assert parse_choice({"steps": plan["steps"]}, [{"uuid": ALICE}]) == {"mode": "follow", "targetUuid": ALICE}


def test_only_explicit_choice_can_reinterpret_empty_native_owner_follow():
    assert parse_choice({"steps": [follow_step()]}, [{"uuid": ALICE}]) is None
    assert parse_choice({"steps": [SPEECH]}, []) is None
    stop = {"mode": "stop"}
    assert parse_choice({"companion": stop, "steps": []}, []) == stop


def test_real_meeting_with_guard_and_chat_echoes_only_retains_chosen_companion():
    choice = {"mode":"approach", "targetUuid":ALICE, "travel":"teleport"}
    guard = {"tool":"body:native:guard", "args":{}}
    plan = {"steps":[guard, SPEECH], "companion":choice}
    assert parse_choice(plan, [{"uuid":ALICE}]) == choice
    for invalid in ([{**guard,"args":{"targetUuid":BOB}}], [guard,guard], [guard,{"tool":"body:attack"}]):
        with pytest.raises(ValueError):
            parse_choice({"steps":invalid,"companion":choice}, [{"uuid":ALICE}])
    with pytest.raises(ValueError):
        parse_choice({"steps":[guard],"companion":{"mode":"stop"}}, [])


@pytest.mark.parametrize("tool", ["body:observe", "body:inventory", "body:native:context"])
def test_published_argument_free_read_echo_does_not_prevent_meeting(tool):
    choice = {"mode":"approach", "targetUuid":ALICE, "travel":"teleport"}
    read = {"tool":tool, "args":{}}
    plan = {"steps":[SPEECH,read], "companion":choice}
    assert parse_choice(plan, [{"uuid":ALICE}], read_echoes={tool}) == choice
    for steps, available in [([read], set()), ([dict(read,args={"targetUuid":BOB})], {tool}),
                             ([read,read], {tool}), ([SPEECH,SPEECH], {tool})]:
        with pytest.raises(ValueError):
            parse_choice({"steps":steps,"companion":choice}, [{"uuid":ALICE}], read_echoes=available)


def test_real_follow_can_echo_both_matching_identity_fields():
    people = [{"uuid":ALICE,"name":"Alice","aliases":["伙伴"]}, {"uuid":BOB,"name":"Bob","aliases":["伙伴"]}]
    selection = {"mode":"follow", "targetUuid":ALICE, "travel":"auto"}
    for label in ("Alice", "伙伴"):
        plan = {"companion":{**selection, "targetName":label}, "steps":[SPEECH, {"tool":"body:native:guard","args":{}}]}
        assert parse_choice(plan, people) == selection
    for label in ("Bob", "unlisted"):
        with pytest.raises(ValueError):
            parse_choice({"companion":{**selection, "targetName":label}, "steps":[]}, people)


@pytest.mark.parametrize("plan", [
    {"steps": [follow_step(uuid=BOB)]},
    {"steps": [follow_step(uuid=ALICE), follow_step(uuid=ALICE)]},
    {"steps": [follow_step(uuid=ALICE, cooldown=0)]},
    {"steps": [follow_step(uuid=ALICE), {"tool": "body:attack"}]},
    {"steps": [follow_step(uuid=ALICE), SPEECH, SPEECH, SPEECH]},
    {"steps": [follow_step(uuid=ALICE)], "unknown": True},
    {"companion": {"mode": "summon", "targetUuid": ALICE}, "steps": []},
    {"companion": {"mode": "approach", "targetUuid": ALICE}, "steps": [follow_step(uuid=BOB)]},
    {"companion": {"mode": "approach", "targetUuid": ALICE}, "steps": [follow_step(uuid=None)]},
    {"companion": {"mode": "approach", "targetUuid": ALICE}, "steps": [{"tool": "body:move"}]},
    {"companion": {"mode": "stop"}, "steps": [follow_step()]},
    {"companion": {"mode": "approach", "targetUuid": BOB}, "steps": []},
])
def test_invalid_social_choices_never_create_body_actions(plan):
    with pytest.raises(ValueError):
        parse_choice(plan, [{"uuid": ALICE}])


def player(uid=ALICE, x=10, name="Alice", dimension=OVERWORLD):
    return {"uuid": uid, "name": name, "position": pos(x), "dimension": dimension}


def scene(*players, x=0, dimension=OVERWORLD, life="alive", age=0):
    return BodySnapshot(life_state=life, position=pos(x), dimension=dimension,
                        sampled_at=utcnow() - timedelta(seconds=age),
                        raw={"nearbyPlayers": list(players), "socialWalkAvailable": True})


@pytest.fixture
def loop():
    now = [0]
    return MaidCompanions(clock=lambda: now[0]), now


@pytest.mark.parametrize("make_snapshot", [
    lambda: scene(player(dimension=NETHER)),
    lambda: scene(player(x=25)),
    lambda: scene(player(), life="unloaded"),
    lambda: scene(player(), life="dead"),
    lambda: scene(player(), age=60),
    lambda: scene(player(), age=-15),
    lambda: scene(player(x=float("inf"))),
    lambda: scene(player(x=float("nan"))),
    lambda: scene(player(x=True)),
    lambda: scene(player(uid="Alice")),
    lambda: scene(player(name="")),
    lambda: scene({"uuid": ALICE}),
    lambda: BodySnapshot(life_state="alive", position=pos(0), dimension=OVERWORLD, raw={"chat": player()}),
    lambda: None,
])
def test_never_select_from_unusable_or_invented_evidence(loop, make_snapshot):
    snapshot = make_snapshot()
    tracking, _ = loop
    assert tracking.context(snapshot)["characters"] == []
    assert not tracking.choose("follow", ALICE, snapshot)
    assert tracking.next_step(snapshot) is None


def test_model_may_choose_any_observed_player_independent_of_name_and_owner(loop):
    tracking, now = loop
    obs = scene(player(name="Same"), player(BOB, x=12, name="Same"))
    ids = [p["uuid"] for p in tracking.context(obs)["characters"]]
    assert ids == [ALICE, BOB]
    assert not tracking.choose("follow", "Same", obs)
    assert tracking.choose("follow", BOB, obs)
    assert tracking.next_step(obs).args == {**pos(12), "dimension": OVERWORLD}
    assert tracking.choose("approach", ALICE, obs)
    assert tracking.next_step(obs) is None
    now[0] += 3
    assert tracking.next_step(obs).args == {**pos(10), "dimension": OVERWORLD}
    assert not tracking.choose("follow", "someone else", obs)
    assert tracking.context(obs)["selection"]["uuid"] == ALICE
    assert tracking.choose("stop", None, obs)
    assert not tracking.active and tracking.next_step(obs) is None


def test_approach_requires_observed_proximity(loop):
    tracking, now = loop
    obs = scene(player())
    assert tracking.choose("approach", ALICE, obs)
    assert tracking.next_step(obs).tool == "body:move"
    assert tracking.context(obs)["status"] == "tracking"
    now[0] += 5
    assert tracking.next_step(scene(player(x=15), x=7)).args == {**pos(15), "dimension": OVERWORLD}
    arrived = tracking.context(scene(player(x=15), x=13))
    assert arrived["selection"] is None and arrived["status"] == "arrived"


def test_follow_resumes_as_target_moves_with_hysteresis(loop):
    tracking, now = loop
    assert tracking.choose("follow", ALICE, scene(player(x=2)))
    assert tracking.status == "alongside" and tracking.active
    assert tracking.next_step(scene(player(x=4))) is None
    assert tracking.next_step(scene(player(x=7))).args == {**pos(7), "dimension": OVERWORLD}
    now[0] += 3
    assert tracking.next_step(scene(player(x=12), x=2)).args == {**pos(12), "dimension": OVERWORLD}
    assert tracking.next_step(scene(player(x=13), x=11)) is None
    assert tracking.status == "alongside" and tracking.active
    # A change from following to a one-time approach should close the remaining gap.
    assert tracking.choose("approach", ALICE, scene(player(x=15), x=11))
    now[0] += 3
    assert tracking.next_step(scene(player(x=15), x=11)).args == {**pos(15), "dimension": OVERWORLD}


def test_target_lost_avoids_stale_destination_and_switches_world(loop):
    tracking, now = loop
    obs = scene(player())
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(obs)
    now[0] = 5
    assert tracking.next_step(scene()) is None and tracking.status == "out_of_sight"
    now[0] = 12
    assert tracking.next_step(scene(player(x=15))).args == {**pos(15), "dimension": OVERWORLD}
    now[0] = 13
    assert tracking.next_step(scene()) is None
    now[0] = 29
    assert tracking.next_step(scene()) is None
    assert not tracking.active and tracking.status == "target_lost"
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(scene(dimension=NETHER)) is None and not tracking.active


def test_no_blind_retry_during_work_danger_or_unknown_receipt(loop):
    tracking, now = loop
    obs = scene(player())
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(obs, busy=True) is None
    assert tracking.next_step(obs)
    now[0] += 500
    assert tracking.next_step(obs, busy=True) is None
    assert tracking.active and tracking.attempts == 1


@pytest.mark.parametrize("activity", [
    {"socialWalkAvailable": False}, {"resident": {"sleeping": True}}, {"resident": {"downed": True}},
    {"resident": {"activeRequest": "original-request"}}, {"resident": {"leased": True}},
    {"resident": {"thinking": True}}, {"resident": {"recovery": "unknown_no_replay_query_original_request"}},
    {"resident": {"expedition": {"pendingTravelRequestId": "pending"}}},
    {"resident": {"combat": {"targetId": "mob"}}}, {"resident": {"expedition": {"state": "inspect_original_travel"}}},
])
def test_existing_native_activities_take_priority(loop, activity):
    tracking, _ = loop
    obs = scene(player())
    obs.raw.update(activity)
    if "resident" in obs.raw:
        obs.raw["resident"]["loaded"] = True
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(obs) is None
    assert tracking.next_step(scene(player())).tool == "body:move"


def test_native_auto_defence_task_remains_walkable_for_available_resident():
    obs = scene(player())
    obs.raw.update(taskId="touhou_little_maid:attack", resident={"loaded": True, "leased": False,
                   "thinking": False, "activeRequest": "none", "combat": {}, "expedition": {}})
    assert walk_available(obs)
    del obs.raw["socialWalkAvailable"]
    assert not walk_available(obs)


def test_unreachable_destination_yields_and_suppresses_rapid_reselection(loop):
    tracking, now = loop
    obs = scene(player())
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(obs)
    now[0] = 20
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(obs) is None
    now[0] = 30
    assert tracking.next_step(obs)
    now[0] = 60
    assert tracking.next_step(obs) is None
    assert tracking.status == "path_unavailable" and not tracking.active
    retained = tracking.context(obs)["characters"]
    assert len(retained) == 1 and retained[0]["uuid"] == ALICE and retained[0]["retryAfterSeconds"] == 90
    assert not tracking.choose("follow", ALICE, obs)
    now[0] = 160
    assert tracking.choose("follow", ALICE, obs)


def compass(*characters, dimension=OVERWORLD, x=0):
    result = scene(dimension=dimension, x=x)
    result.raw["characterDirectory"] = list(characters)
    return result


def blocked_walk(request="blocked-walk", reason="path_blocked", *, terminal=True):
    return ActionReceipt(request_id=request, verb="move", status="failed" if terminal else "unknown", terminal=terminal,
                         text="receipt: failed", data={"data": {"observation": {"reason": reason}}})


@pytest.mark.parametrize("start,target", [(0, 14), (4, 10), (0, 10)])
def test_blocked_walk_waits_only_for_the_same_route(loop, start, target):
    tracking, now = loop
    first = compass(player())
    assert tracking.choose("follow", ALICE, first, travel="walk")
    leg = tracking.next_step(first)
    tracking.settle_walk(leg, blocked_walk())
    # Changed endpoints can proceed on the next tick. The unchanged route used
    # to be submitted again when the old walk timer expired.
    now[0] = 31 if (start, target) == (0, 10) else 3
    current = compass(player(x=target), x=start)
    assert tracking.choose("follow", ALICE, current, travel="walk")
    next_leg = tracking.next_step(current, can_teleport=True)
    if (start, target) == (0, 10):
        assert next_leg is None and tracking.active
        assert tracking.context(current)["blockedWalk"]["reason"] == "path_blocked"
        now[0] = 91
        next_leg = tracking.next_step(current, can_teleport=True)
    assert next_leg.tool == "body:move" and next_leg.args["x"] == target


def test_new_elevation_reopens_the_route_before_the_cooldown(loop):
    tracking, now = loop
    first = compass(player())
    assert tracking.choose("follow", ALICE, first, travel="walk")
    leg = tracking.next_step(first)
    tracking.settle_walk(leg, blocked_walk())
    now[0] = 3
    lower = player()
    lower["position"]["y"] -= 1
    obs = compass(lower)
    assert "blockedWalk" not in tracking.context(obs)
    assert tracking.next_step(obs, can_teleport=True).args["y"] == 63


@pytest.mark.parametrize("reason", ["path_blocked", "walk_timeout", "inventory_opened", None])
def test_only_a_terminal_navigation_failure_enables_auto_fallback(loop, reason):
    tracking, now = loop
    first = compass(player())
    assert tracking.choose("approach", ALICE, first)
    leg = tracking.next_step(first, can_teleport=True)
    tracking.settle_walk(leg, blocked_walk(reason=reason, terminal=reason is not None))
    now[0] = 3
    next_leg = tracking.next_step(first, can_teleport=True)
    if reason in {"path_blocked", "walk_timeout"}:
        assert next_leg.tool == "body:native:rendezvous" and next_leg.args == {"targetUuid": ALICE}
        now[0] = 100
        assert tracking.next_step(first, can_teleport=True) is None
    else:
        assert next_leg is None


def test_host_uses_the_exact_journalled_walk_receipt(tmp_path):
    async def run():
        actor = role(body_kind="maid", allowed_tools=["body:move"])
        body = SimBody(body_id=str(actor.body_id))
        await body.spawn()
        journal = ActionJournal(tmp_path / "actions.sqlite3")
        host = NpcHost(actor, body, NpcPlanner(actor, None), None, journal)
        try:
            obs = compass(player())
            assert host.companions.choose("follow", ALICE, obs, travel="walk")
            step = host.companions.next_step(obs)
            trip = host.runtime.submit_intent(IDLE_GOAL, agent=actor.id, steps=[step.model_dump()])
            host.companion_trip = trip
            for request in ("walk_original", "walk_unrelated"):
                journal.begin(str(actor.body_id), step.action(request))
            journal.settle(str(actor.body_id), blocked_walk("walk_unrelated"))
            trip.action_receipts["walk_original"] = {"verb": "move"}
            trip.state = "paused"
            host._settle_companion_trip(str(actor.body_id))
            assert host.companion_trip is trip
            assert host.companions.context(obs).get("blockedWalk") is None
            journal.settle(str(actor.body_id), blocked_walk("walk_original"))
            host._settle_companion_trip(str(actor.body_id))
            assert host.companion_trip is None
            assert host.companions.context(obs)["blockedWalk"]["requestId"] == "walk_original"
        finally:
            await host.close()
            journal.close()
    asyncio.run(run())


def test_targeted_navigation_selects_and_releases_only_the_current_character(loop):
    tracking, now = loop
    def sample(held, *players):
        result = compass(*players)
        result.raw["socialNavigationTargetUuid"] = held
        return result
    near = sample("", player(x=2), player(BOB, x=4))
    assert tracking.choose("follow", ALICE, near)
    first = tracking.next_step(near)
    assert first.tool == "body:move" and first.args["targetUuid"] == ALICE
    held = sample(ALICE, player(x=2), player(BOB, x=4))
    assert tracking.next_step(held) is None
    assert tracking.choose("follow", BOB, held)
    release = tracking.next_step(held)
    assert release.tool == "body:native:release_rendezvous" and release.args == {"targetUuid": ALICE}
    now[0] = 5
    assert tracking.next_step(sample("", player(BOB, x=9))).args["targetUuid"] == BOB
    active = sample(BOB, player(BOB, x=2))
    assert tracking.next_step(active) is None
    assert tracking.choose("stop", None, active)
    assert tracking.next_step(active).args == {"targetUuid": BOB}
    assert tracking.next_step(active) is None
    assert tracking.next_step(sample("", player(BOB))) is None


def test_approach_and_disappeared_targets_restore_prior_native_navigation(loop):
    tracking, now = loop
    here = compass(player(x=2))
    here.raw["socialNavigationTargetUuid"] = ALICE
    assert tracking.choose("approach", ALICE, here)
    assert not tracking.active and tracking.next_step(here).tool == "body:native:release_rendezvous"
    assert tracking.choose("follow", ALICE, here)
    assert tracking.next_step(here) is None
    missing = compass()
    missing.raw["socialNavigationTargetUuid"] = ALICE
    assert tracking.next_step(missing) is None
    now[0] += 16
    assert tracking.next_step(missing).args == {"targetUuid": ALICE}


def test_selecting_the_original_owner_keeps_native_follow_without_repeated_registration(loop):
    tracking, now = loop
    near = compass(player(x=2))
    near.raw.update(socialNavigationTargetUuid="", ownerId=ALICE)
    assert tracking.choose("follow", ALICE, near)
    for elapsed in (0, 4, 32, 64):
        now[0] = elapsed
        assert tracking.next_step(near) is None
    assert tracking.active and tracking.status == "alongside"


def test_target_moving_while_walking_does_not_look_like_repeated_path_failure(loop):
    tracking, now = loop
    initial = compass(player(x=10))
    assert tracking.choose("follow", ALICE, initial)
    assert tracking.next_step(initial, can_teleport=True).tool == "body:move"
    now[0] = 31
    assert tracking.next_step(initial, can_teleport=True).tool == "body:move"
    now[0] = 35
    replacement = tracking.next_step(compass(player(x=16)), can_teleport=True)
    assert replacement.tool == "body:move" and replacement.args["x"] == 16


def test_compass_selects_by_name_beyond_sight_and_paths_to_current_position(loop):
    tracking, now = loop
    observed = compass(player(x=55))
    offered = tracking.context(observed)
    assert offered["source"] == "skill_compass"
    assert offered["characters"][0]["position"] == pos(55)
    selection = parse_choice({"steps": [], "companion": {"mode": "follow", "targetName": "Alice"}}, offered["characters"])
    assert selection == {"mode": "follow", "targetUuid": ALICE}
    assert tracking.choose("follow", ALICE, compass(player(x=68)))
    assert tracking.next_step(compass(player(x=64))).args == {**pos(64), "dimension": OVERWORLD}
    with pytest.raises(ValueError, match="choose_one_character_uuid"):
        parse_choice({"steps": [], "companion": {"mode": "follow", "targetName": "ALICE"}},
                     tracking.context(compass(player(), player(BOB, name="Alice")))["characters"])


@pytest.mark.parametrize("dimension,x", [(NETHER, 8), (OVERWORLD, 1800)])
def test_remote_cast_is_target_bound_and_never_reissued_while_unsettled(loop, dimension, x):
    tracking, now = loop
    obs = compass(player(x=x, dimension=dimension))
    assert tracking.choose("follow", ALICE, obs)
    step = tracking.next_step(obs, can_teleport=True)
    assert step.tool == "body:native:rendezvous" and step.args == {"targetUuid": ALICE}
    now[0] += 100
    assert tracking.next_step(obs, can_teleport=True) is None
    assert tracking.context(obs)["status"] == "check_original_rendezvous_receipt"
    assert tracking.context(compass(player(x=x, dimension=dimension), x=x, dimension=dimension))["status"] == "alongside"


def test_explicit_remote_cast_uses_the_ready_turn_even_after_a_local_walk(loop):
    tracking, _ = loop
    local = compass(player())
    assert tracking.choose("follow", ALICE, local)
    assert tracking.next_step(local).tool == "body:move"
    remote = compass(player(), player(BOB, dimension=NETHER))
    remote.raw["socialNavigationTargetUuid"] = ALICE
    assert tracking.choose("approach", BOB, remote, travel="teleport", turn_hash="a1b2c3d4e5f6")
    action = tracking.next_step(remote, can_teleport=True)
    assert action.tool == "body:native:rendezvous" and action.args == {"targetUuid": BOB}
    assert tracking.turn_hash == "a1b2c3d4e5f6"


def test_explicit_remote_cast_reports_why_the_selected_trip_could_not_dispatch(loop):
    tracking, _ = loop
    remote = compass(player(dimension=NETHER))
    assert tracking.choose("approach", ALICE, remote, travel="teleport", turn_hash="a1b2c3d4e5f6")
    remote.raw["socialWalkAvailable"] = False
    assert tracking.next_step(remote, can_teleport=True) is None
    assert tracking.context(remote)["lastTransfer"] == {
        "targetUuid": ALICE, "turnHash": "a1b2c3d4e5f6", "stage": "before_dispatch",
        "status": "rejected", "message": "rendezvous_body_unavailable",
    }
    assert not tracking.active


@pytest.mark.parametrize("refusal", [None, "rendezvous_body_unavailable", "rendezvous_skill_unavailable"])
def test_portal_meeting_decision_dispatches_or_reports_a_preflight_refusal(tmp_path, refusal):
    async def run():
        actor = role(id="yui", body_kind="maid", activity_review_seconds=90,
                     allowed_tools=["body:move", "body:native:rendezvous"])
        body = SimBody(body_id=str(actor.body_id))
        await body.spawn()
        caps = body.capabilities()
        caps.native_actions.append(NativeAction(name="rendezvous"))
        body.capabilities = lambda: caps
        observed = compass(player(dimension=NETHER))
        observed.raw["resident"] = {"loaded": True}
        answer = {"steps": [], "companion": {"mode": "approach", "travel": "teleport", "targetUuid": ALICE}}
        turn_id = "5e68536f-0334-4442-8f73-130c9a963add"
        turn_hash = hashlib.sha256(turn_id.encode()).hexdigest()[:12]
        tokens = tmp_path / "turn.token"
        tokens.write_text("test-token", encoding="ascii")

        def offer(req):
            assert json.loads(req.content)["scene"]["maidCompanions"]["teleportAvailable"] is True
            if refusal == "rendezvous_body_unavailable":
                observed.raw.update(sitting=True, socialWalkAvailable=False)
            return httpx.Response(200, json={"state": "answered", "id": turn_id, "answer": answer})

        async def snapshot():
            return observed.model_copy(deep=True)

        body.snapshot = snapshot
        turns = ResidentTurnsClient(actor, {"endpoint": "http://127.0.0.1/api/v1/resident-turns/yui",
                                            "tokenFile": str(tokens)},
                                    http=httpx.AsyncClient(transport=httpx.MockTransport(offer)))
        journal = ActionJournal(tmp_path / "actions.sqlite3")
        host = NpcHost(actor, body, NpcPlanner(actor, None, resident_turns=turns), None, journal)

        if refusal == "rendezvous_skill_unavailable":
            async def plan_then_remove_capability(intent, context):
                steps = await host._plan(intent, context)
                context.capabilities.native_actions.clear()
                return steps

            host.runtime.planner = plan_then_remove_capability
        try:
            intent = host.runtime.submit_intent(IDLE_GOAL, agent=actor.id)
            await host.runtime.run_intent(intent)
            assert intent.resident_turn_hash == turn_hash
            host._settle_companion_trip(str(actor.body_id))
            last_transfer = host.companions.context(observed)["lastTransfer"]
            assert last_transfer["turnHash"] == turn_hash
            if refusal:
                assert not body.acts
                assert not journal.recent(str(actor.body_id))
                assert not host.companions.active
                assert not host.companion_trip
                assert last_transfer["message"] == refusal
                assert "requestId" not in last_transfer
                if refusal == "rendezvous_skill_unavailable":
                    assert intent.state == "failed"
            else:
                action, = body.acts
                assert action.name == "rendezvous" and action.args == {"targetUuid": ALICE}
                assert journal.resident_turn_hash(action.request_id) == turn_hash
                receipt, = intent.receipts
                assert receipt.request_id == action.request_id and receipt.terminal
                assert last_transfer["requestId"] == receipt.request_id and last_transfer["status"] == "completed"
        finally:
            await turns.close()
            await host.close()

    asyncio.run(run())


def test_shared_skill_permission_required_and_directory_removal_wins_over_old_sight(loop):
    tracking, _ = loop
    obs = compass(player(x=500))
    obs.raw["nearbyPlayers"] = [player(BOB)]
    assert not tracking.choose("follow", BOB, obs)
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(obs, can_teleport=False).args == {**pos(32), "dimension": OVERWORLD}
    assert not tracking.choose("follow", ALICE, compass())


def test_requested_spell_on_older_bridge_reports_unavailable(loop):
    tracking, _ = loop
    obs = scene(player(x=12))
    assert tracking.choose("approach", ALICE, obs, travel="teleport")
    assert tracking.next_step(obs) is None
    assert tracking.status == "rendezvous_skill_unavailable"


@pytest.mark.parametrize("first_leg", ["cast", "already_alongside"])
def test_explicit_meeting_spell_is_not_recast_when_followed_peer_walks_away(loop, first_leg):
    from agent_mc_harness.models import ActionReceipt
    tracking, now = loop
    if first_leg == "cast":
        start = compass(player(dimension=NETHER))
        assert tracking.choose("follow", ALICE, start, travel="teleport")
        assert tracking.next_step(start, can_teleport=True).tool == "body:native:rendezvous"
        tracking.settle_transfer(ALICE, ActionReceipt(request_id="arrived-for-follow", verb="native",
                                                     status="completed", terminal=True))
    else:
        assert tracking.choose("follow", ALICE, compass(player(x=1)), travel="teleport")
    now[0] += 4
    next_scene = compass(player(x=10))
    next_scene.raw["socialNavigationTargetUuid"] = ALICE
    step = tracking.next_step(next_scene, can_teleport=True)
    assert step.tool == "body:move" and step.args["targetUuid"] == ALICE


def test_failed_remote_result_gives_planner_the_reason_and_no_new_charge(loop):
    from agent_mc_harness.models import ActionReceipt
    tracking, now = loop
    obs = compass(player(dimension=NETHER))
    assert tracking.choose("follow", ALICE, obs)
    assert tracking.next_step(obs, can_teleport=True)
    receipt = ActionReceipt(request_id="test-travel-rejected", verb="native", status="rejected", terminal=True, text="receipt: rejected",
                            data={"data": {"observation": {"reason": "insufficient_mana"}}})
    tracking.settle_transfer(ALICE, receipt)
    assert not tracking.active and not tracking.choose("follow", ALICE, obs)
    assert tracking.context(obs)["lastTransfer"]["message"] == "insufficient_mana"
    now[0] += 100
    assert tracking.choose("follow", ALICE, obs)

def test_explicit_overland_travel_uses_bounded_legs_without_charging_and_forbids_other_dimension(loop):
    tracking, now = loop
    obs = compass(player(x=950))
    obs.raw["socialNavigationTargetUuid"] = ""
    assert tracking.choose("approach", ALICE, obs, travel="walk")
    assert tracking.next_step(obs, can_teleport=True).args == {**pos(32),"dimension": OVERWORLD,"targetUuid": ALICE}
    now[0] += 8
    second = compass(player(x=950), x=32)
    second.raw["socialNavigationTargetUuid"] = ALICE
    assert tracking.next_step(second, can_teleport=True).args == {**pos(64),"dimension": OVERWORLD,"targetUuid": ALICE}
    now[0] += 8
    assert tracking.next_step(compass(player(dimension=NETHER)), can_teleport=True) is None
    assert tracking.status == "different_dimension_requires_rendezvous"


def test_follow_blocked_walk_after_recent_rendezvous_waits_instead_of_looping(loop):
    tracking, now = loop
    first = compass(player(x=20), x=0)
    assert tracking.choose("follow", ALICE, first)
    leg1 = tracking.next_step(first, can_teleport=True)
    assert leg1.tool == "body:move"
    tracking.settle_walk(leg1, blocked_walk("walk-1"))
    now[0] += 3
    spell = tracking.next_step(first, can_teleport=True)
    assert spell.tool == "body:native:rendezvous" and spell.args == {"targetUuid": ALICE}
    tracking.settle_transfer(ALICE, ActionReceipt(request_id="rv-1", verb="native", status="completed", terminal=True))
    # Rendezvous landed 6 blocks away (> FOLLOW_AGAIN_RANGE); walking to the unmoved target still blocks.
    now[0] += 3
    after_rv = compass(player(x=20), x=14)
    leg2 = tracking.next_step(after_rv, can_teleport=True)
    assert leg2.tool == "body:move"
    tracking.settle_walk(leg2, blocked_walk("walk-2"))
    now[0] += 3
    # Must wait instead of recasting rendezvous or repeating the blocked move.
    assert tracking.next_step(after_rv, can_teleport=True) is None
    assert tracking.status == "path_blocked_waiting_for_change"
    # Once the target moves >= 2 blocks, walking resumes normally.
    now[0] += 3
    moved_peer = compass(player(x=24), x=14)
    leg3 = tracking.next_step(moved_peer, can_teleport=True)
    assert leg3.tool == "body:move" and leg3.args["x"] == 24


@pytest.mark.parametrize("mode,flag,x,tracking", [
    ("follow", True, 12, True), ("follow", 1, 12, False), ("follow", False, 12, False),
    ("approach", True, 12, False), ("follow", True, 150, False),
])
def test_follow_only_opt_in_and_no_redirect_for_distant_waypoints(loop, mode, flag, x, tracking):
    navigation, _ = loop
    snap = compass(player(x=x))
    snap.raw.update(socialNavigationTargetUuid="", canTrackCharacter=flag)
    assert navigation.choose(mode, ALICE, snap, travel="walk")
    leg = navigation.next_step(snap)
    assert leg.tool == "body:move" and leg.args["targetUuid"] == ALICE
    assert ("trackCharacter" in leg.args) is tracking
    if tracking:
        assert leg.args["trackCharacter"] is True
        navigation.settle_walk(leg, blocked_walk(reason="no_reachable_native_path"))
        assert navigation.next_step(snap) is None


def test_missing_tracking_fact_does_not_upgrade_previous_contract(loop):
    navigation, _ = loop
    snap = compass(player())
    snap.raw["socialNavigationTargetUuid"] = ""
    assert navigation.choose("follow", ALICE, snap)
    assert "trackCharacter" not in navigation.next_step(snap).args


def guide_follow(distance, *, generation="a", stamp=None, tick=0):
    here = compass(player(x=distance))
    if stamp is None:
        stamp = (utcnow() - timedelta(seconds=3) + timedelta(milliseconds=tick * 100)).isoformat()
    here.raw.update(socialNavigationTargetUuid="", ownerId=ALICE, maidId=BOB,
                    generationSha256=generation, sampledAt=stamp,
                    follow={"active": True, "temporaryWait": False},
                    guideCompanion={"ownerId": ALICE, "maidId": BOB, "ready": True, "following": True,
                                    "source": "native_player_guide"})
    return here


def test_verified_native_leader_follow_closes_without_a_competing_walk(loop):
    tracking, now = loop
    start = guide_follow(14)
    assert tracking.choose("follow", ALICE, start)
    for tick, gap in ((0,14), (2,11), (4,8), (6,5), (8,2)):
        now[0] = tick
        assert tracking.next_step(guide_follow(gap, tick=tick), can_teleport=True) is None
    assert tracking.status == "alongside" and tracking.attempts == 0
    assert not tracking.remote_sent and tracking.last_goal is None


def test_native_follow_stall_needs_new_sample_and_returns_to_checked_walk(loop):
    tracking, now = loop
    start = guide_follow(11)
    assert tracking.choose("follow", ALICE, start)
    assert tracking.next_step(start) is None
    now[0] = 4
    assert tracking.next_step(start) is None
    fresh = guide_follow(11.5, tick=4)
    move = tracking.next_step(fresh, can_teleport=True)
    assert move.tool == "body:move" and move.args["x"] == 11.5 and move.args["targetUuid"] == ALICE


def test_expired_native_sample_does_not_gain_time_from_inventory_read(loop):
    tracking, now = loop
    fresh = guide_follow(16)
    assert tracking.choose("follow", ALICE, fresh)
    assert tracking.next_step(fresh) is None
    now[0] = 5
    for stamp in ("invalid", 123, utcnow().replace(tzinfo=None).isoformat(),
                  (utcnow() - timedelta(seconds=15)).isoformat()):
        assert tracking.next_step(guide_follow(16, stamp=stamp)) is None
    assert tracking.next_step(guide_follow(16, tick=5)).tool == "body:move"


def test_native_follow_does_not_reuse_observations_after_switch_or_stop(loop):
    tracking, now = loop
    first = guide_follow(16)
    assert tracking.choose("follow", ALICE, first)
    assert tracking.next_step(first) is None
    now[0] = 5
    assert tracking.next_step(guide_follow(16, generation="b")) is None
    assert tracking.choose("stop", None, None)
    now[0] = 10
    second = guide_follow(16, generation="b")
    assert tracking.choose("follow", ALICE, second)
    assert tracking.next_step(second) is None
    assert tracking.choose("approach", ALICE, second)
    assert tracking.next_step(second).tool == "body:move"


def test_bounded_delegate_wait_does_not_follow_a_runner_forever(loop):
    tracking, now = loop
    assert tracking.choose("follow", ALICE, guide_follow(10))
    for tick in (0,3,6):
        now[0] = tick
        assert tracking.next_step(guide_follow(10+tick, tick=tick)) is None
    now[0] = 9
    move = tracking.next_step(guide_follow(19, tick=9))
    assert move.tool == "body:move" and move.args["x"] == 19


@pytest.mark.parametrize("kind", ["no_guard","foreign","not_following","far","explicit","cross_world"])
def test_yield_only_to_proven_local_native_follow(loop, kind):
    tracking, _ = loop
    snap = guide_follow(14 if kind != "far" else 40)
    if kind == "no_guard":
        snap.raw.pop("guideCompanion")
    if kind == "foreign":
        snap.raw["guideCompanion"]["ownerId"] = BOB
    if kind == "not_following":
        snap.raw["follow"]["active"] = False
    if kind == "cross_world":
        snap.raw["characterDirectory"][0]["dimension"] = NETHER
    direct = kind == "explicit"
    assert tracking.choose("follow", ALICE, snap, travel="teleport" if direct else "auto")
    expected = "body:native:rendezvous" if direct or kind == "cross_world" else "body:move"
    assert tracking.next_step(snap, can_teleport=True).tool == expected
