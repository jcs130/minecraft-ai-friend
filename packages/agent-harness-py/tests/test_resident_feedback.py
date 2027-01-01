"""Cross-check feedback with the native public receipt shape and original body scope."""
import time
from datetime import timedelta
from types import SimpleNamespace

import pytest

from agent_mc_harness.models import BodySnapshot, BodyAction, ActionReceipt
from agent_mc_harness.npc import reviewed_steps
from agent_mc_harness import resident_feedback as fb
from agent_mc_harness.runtime import PlanContext
from simbody import SimBody
from test_server_npc import role
from test_maid_companions import ALICE, BOB, OVERWORLD, NETHER, player



def spot(x=0, y=64, z=1):
    return dict(x=x, y=y, z=z)


def observation(**kw):
    raw = {"bodyId": ALICE, "canAct": True, "nearbyPlayers": [], **kw}
    return BodySnapshot(life_state="alive", dimension=OVERWORLD, position=spot(), health=20, max_health=20, raw=raw)


def route(target, reason="", *, ident=ALICE, age=60, seq=0, position=None):
    key = f"walk_{seq:05d}"
    act = BodyAction(request_id=key, verb="move", args=target)
    state = "completed" if not reason else "failed" if reason == "timeout" else "rejected"
    data = dict(position or (spot() if reason else target), dimension=OVERWORLD,
                measuredArrival=not reason, observedAt=int((time.time() - age) * 1000))
    if reason:
        data.update(reason=reason, target=target, effectsApplied=False)
    rec = dict(action="walk", terminal=True, status=state, operationId=key, bodyId=ident, data=data)
    return act, ActionReceipt(request_id=key, verb="move", status=state, terminal=True,
                              data=dict(villagerAction="walk", reply=dict(receipt=rec, data=data)))


@pytest.mark.parametrize("reason", ["target_feet_blocked", "target_head_blocked"])
def test_native_blocked_cell_survives_other_actions_and_rounding_until_success(reason):
    obs = observation()
    routes = [route(spot(5), seq=2), route(spot(-2.01), reason, seq=1, age=700)]
    advice = fb.patrol_routes(obs, ALICE, routes)
    assert advice["reached"] == [[5, 64, 1]]
    target = spot(-2.9)
    assert fb.avoid_route(advice, obs, target)
    assert not fb.avoid_route(advice, obs, spot(-2.0))
    assert not fb.avoid_route(advice, obs, spot(-2.9, y=65))
    fresh = [route(target, seq=3, age=4)] + routes
    assert not fb.avoid_route(fb.patrol_routes(obs, ALICE, fresh), obs, target)
    obs.dimension = NETHER
    assert not fb.avoid_route(advice, obs, target)
    assert not fb.patrol_routes(obs, ALICE, routes)


def test_observed_footing_is_a_hint_not_a_completed_task_or_fabricated_tile():
    obs = observation()
    data = [route(spot(11, 66), "timeout", position=spot(10.5), age=90, seq=1),
            route(spot(11, 66), "timeout", position=spot(10.5), age=110, seq=2)]
    hints = fb.patrol_routes(obs, ALICE, data)
    assert hints["seenStanding"] == [[10.5, 64, 1]]
    assert hints["reached"] == [] and not hints["avoidCells"]
    assert not fb.patrol_routes(obs, ALICE, [data[0]] * 4)
    assert not fb.patrol_routes(obs, ALICE, [route(spot(5), position=spot(10))])


def test_a_timeout_cannot_suggest_a_wall_or_override_a_new_observation():
    obs = observation()
    history = [route(spot(8), "timeout"), route(spot(7), age=58, seq=1)]
    hints = fb.patrol_routes(obs, ALICE, history)
    assert hints["avoidCells"] == []
    assert hints["reached"] == [[7, 64, 1]]


def test_idle_patrol_omits_native_already_in_range_and_its_dependent_caption():
    obs = observation(protocol="qiandengji-villager-body/v1")
    advice = fb.patrol_routes(obs, ALICE, [])
    assert fb.avoid_route(advice, obs, spot(-2))
    assert not fb.avoid_route(advice, obs, spot(-2.01))
    assert not fb.avoid_route(advice, obs, spot(-2, y=65))
    assert not fb.avoid_route(advice, obs, dict(spot(-1), dimension=NETHER))
    assert not fb.patrol_routes(obs, BOB, [])
    actor = role(body_kind="villager", allowed_tools=["body:observe", "body:move", "body:chat", "body:stop"])
    context = PlanContext(snapshot=obs, life_view={"patrolRoutes": advice}, capabilities=SimBody().capabilities())
    move = dict(tool="body:move", args=spot(-1))
    say = dict(tool="body:chat", args={"text": "已经走过这一段。"})
    assert reviewed_steps(actor, context, [move, say]) == []
    obs.health = 3
    assert reviewed_steps(actor, context, [move])[0].args == spot(-1)


def test_two_stalled_walks_pause_only_that_approach_until_fresh_recheck():
    obs = observation()
    target = spot(-6.2)
    now = time.time()
    first = route(target, "timeout", age=300, seq=1)
    second = route(target, "timeout", age=100, seq=2)
    history = [second, first]
    advice = fb.patrol_routes(obs, ALICE, history, now=now)
    assert not advice["avoidCells"] and advice["retryLaterCells"] == [[-7, 64, 1]]
    assert fb.avoid_route(advice, obs, spot(-6.8))
    assert not fb.avoid_route(advice, obs, spot(-6))
    assert not fb.avoid_route(advice, obs, spot(-6.2, y=65))
    assert not fb.patrol_routes(obs, ALICE, [first] * 4)
    assert not fb.patrol_routes(obs, ALICE, [second, route(target, "timeout", age=1900, seq=3)])
    assert not fb.patrol_routes(obs, ALICE, [second, route(target, "timeout", ident=BOB, age=200, seq=4)])
    obs.position = spot(.25)
    assert not fb.patrol_routes(obs, ALICE, history)
    obs.position = spot()
    obs.sampled_at += timedelta(seconds=501)
    assert not fb.patrol_routes(obs, ALICE, history, now=now + 501)


def test_a_real_arrival_resets_timeout_streak_even_inside_tolerance():
    obs = observation()
    target = spot(9)
    first = route(target, "timeout", age=300, seq=1)
    success = route(target, position=spot(7.7), age=180, seq=2)
    second = route(target, "timeout", age=40, seq=3)
    assert not fb.patrol_routes(obs, ALICE, [second, success, first])


@pytest.mark.parametrize("key,value", [("action", "speak"), ("operationId", "other_request"),
                                        ("bodyId", BOB), ("terminal", False), ("status", "failed")])
def test_forbidden_partial_or_unrelated_receipts_do_not_teach_routes(key, value):
    example = route(spot(9), "target_head_blocked")
    example[1].data["reply"]["receipt"][key] = value
    assert not fb.patrol_routes(observation(), ALICE, [example])


def test_local_patrol_expiry_and_native_schedule():
    rows = [route(spot(-5), "target_head_blocked", age=1800)]
    assert not fb.patrol_routes(observation(), ALICE, rows)
    rows.append(route(spot(-5), "target_feet_blocked", age=2220, seq=1))
    assert fb.patrol_routes(observation(), ALICE, rows)["avoidCells"]
    for props in (dict(sleeping=True), dict(canAct=False), dict(trading=True), dict(instanceId="trial"),
                  dict(duty={"movementOwnedByServer": True}), dict(bodyId=BOB)):
        assert not fb.patrol_routes(observation(**props), ALICE, rows)
    obs = observation()
    obs.sampled_at -= timedelta(seconds=10)
    assert not fb.patrol_routes(obs, ALICE, rows)


def test_review_rejects_whole_dependent_tail_without_substituting_a_different_action():
    actor = role(body_kind="villager", allowed_tools=["body:observe", "body:move", "body:chat", "body:stop"])
    obs = observation()
    advice = fb.patrol_routes(obs, ALICE, [route(spot(-4.1), "target_feet_blocked")])
    context = PlanContext(snapshot=obs, life_view={"patrolRoutes": advice}, capabilities=SimBody().capabilities())
    a = {"tool": "body:move", "args": spot(-4.6)}
    b = {"tool": "body:chat", "args": {"text": "到柜台了。"}}
    assert reviewed_steps(actor, context, [a, b]) == []
    obs.raw["hostilesNearby"] = [{"id": BOB}]
    obs.health = 4
    assert reviewed_steps(actor, context, [a])[0].args == a["args"]


def test_only_failed_native_ambient_delivery_updates_audience_memory():
    snap = observation(nearbyPlayers=[player(x=6)], hostilesNearby=[{"id": BOB}])
    first = fb.audience_scene(snap)
    assert first
    snap.raw["nearbyPlayers"][0]["position"] = spot(4)
    assert fb.audience_scene(snap) != first
    snap.health = 15
    assert fb.audience_scene(snap) is None
    req = "example_warning"
    intent = SimpleNamespace(action_receipts={req: dict(verb="chat")})
    receipt = dict(bodyId=ALICE, operationId=req, action="speak", terminal=True, status="failed",
                   data={"reason":"no_eligible_listener"})
    original = ActionReceipt(request_id=req, verb="chat", status="failed", terminal=True,
                             data={"villagerAction":"speak","reply":{"receipt":receipt}})
    journal = SimpleNamespace(receipt=lambda *args: original)
    assert fb.refused_warning(journal, ALICE, intent)
    assert not fb.refused_warning(journal, BOB, intent)
    original.data["reply"]["receipt"]["operationId"] = "other"
    assert not fb.refused_warning(journal, ALICE, intent)


def test_public_audience_is_separate_from_nearby_presence_and_updates_immediately():
    blocked = dict(player(BOB, 3), canHearNearbyText=False)
    obs = observation(nearbyPlayers=[blocked], hostilesNearby=[])
    assert fb.no_villager_audience(obs) and not fb.nearby_villager_listener(obs)
    assert fb.audience_scene(obs) is None
    assert obs.raw["nearbyPlayers"] == [blocked]
    # The same player can step out from behind a wall without changing cells.
    blocked["canHearNearbyText"] = True
    assert not fb.no_villager_audience(obs) and fb.nearby_villager_listener(obs)
    first = fb.audience_scene(obs)
    assert first
    obs.raw["nearbyPlayers"].append(dict(player(ALICE, 4), canHearNearbyText=True))
    assert fb.audience_scene(obs) != first
    blocked["canHearNearbyText"] = False
    assert fb.nearby_villager_listener(obs)
    obs.raw["nearbyPlayers"][1]["position"] = spot(10)
    assert not fb.nearby_villager_listener(obs) and not fb.no_villager_audience(obs)


def test_unknown_or_legacy_nearby_eligibility_is_not_a_refusal():
    obs = observation(nearbyPlayers=[player(BOB, 5)])
    assert not fb.no_villager_audience(obs) and fb.nearby_villager_listener(obs)
    obs.raw["nearbyPlayers"] = [dict(player(BOB, 5), canHearNearbyText=False)]
    obs.sampled_at -= timedelta(seconds=10)
    assert not fb.no_villager_audience(obs) and not fb.nearby_villager_listener(obs)
    assert not fb.no_villager_audience(None)


def test_unknown_old_history_only_disables_route_advice():
    def incompatible(body_id, *, limit):
        assert limit == 256 and body_id == ALICE
        raise ValueError("old action")
    assert fb.journal_routes(observation(), ALICE, SimpleNamespace(recent=incompatible)) is None


def test_no_route_credit_for_native_arrival_that_did_not_move():
    a, r = route(spot(4))
    data = r.data["reply"]["data"]
    data.update(movedBlocks=0.0, alreadyInRange=True, positionChanged=False)
    r.data["reply"]["receipt"]["data"] = data
    assert fb.patrol_routes(observation(), ALICE, [(a, r)]) is None
