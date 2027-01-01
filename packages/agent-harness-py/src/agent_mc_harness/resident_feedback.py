"""Small, body-scoped hints from native observations. Never issue actions or infer completion."""
from __future__ import annotations

import math
import time

from .maid_companions import nearby_maid_listener
from .models import BodySnapshot

WALK_TOLERANCE = 2.0  # VillagerBodyPort only starts navigation beyond this radius.
STALLED_ROUTE_SECONDS = 600


def point(obj):
    if not isinstance(obj, dict):
        return None
    xyz = tuple(obj.get(k) for k in "xyz")
    return xyz if all(type(v) in (int, float) and -30_000_001 <= v <= 30_000_001 for v in xyz) else None


def cell(xyz):
    return tuple(map(math.floor, xyz))


def fresh(snapshot, now):
    return (snapshot is not None and snapshot.life_state == "alive" and snapshot.dimension
            and -1 <= now - snapshot.sampled_at.timestamp() <= 5 and isinstance(snapshot.raw, dict))


def journal_routes(snapshot, body_id, journal):
    # This optional long lookback must not break a valid turn after a schema upgrade.
    try:
        history = journal.recent(body_id, limit=256)
    except ValueError:
        return None
    return patrol_routes(snapshot, body_id, history)


def patrol_routes(snapshot: BodySnapshot, body_id, history, *, now=None):
    """Newest first. Only this resident's measured steps in this level count as route experience."""
    now = time.time() if now is None else now
    if (not fresh(snapshot, now) or not (here := point(snapshot.position))
            or snapshot.raw.get("bodyId", body_id) != body_id or snapshot.raw.get("instanceId")
            or snapshot.raw.get("trading") or snapshot.raw.get("sleeping") or snapshot.raw.get("canAct") is False):
        return None
    duty = snapshot.raw.get("duty")
    if isinstance(duty, dict) and duty.get("movementOwnedByServer") is True:
        return None
    world = snapshot.dimension
    known = {}
    feet = {}
    stalled: dict[tuple, dict[str, int]] = {}
    arrived = {}
    for action, receipt in history:
        if not (receipt.terminal and receipt.request_id == action.request_id
                and (action.verb == "move" or action.verb == "native" and action.name == "walk")
                and isinstance(receipt.data, dict) and receipt.data.get("villagerAction") == "walk"):
            continue
        reply = receipt.data.get("reply")
        native = reply.get("receipt") if isinstance(reply, dict) else None
        if not (isinstance(native, dict) and native.get("action") == "walk"
                and native.get("bodyId") == body_id and native.get("terminal") is True
                and native.get("operationId") == receipt.request_id and native.get("status") == receipt.status):
            continue
        obs = native.get("data")
        if (not isinstance(obs, dict) or obs != reply.get("data") or obs.get("dimension") != world
                or obs.get("instanceId") or action.args.get("dimension", world) != world):
            continue
        at = obs.get("observedAt")
        to = point(action.args)
        actual = point(obs)
        if not (type(at) is int and 0 <= now - at / 1000 <= 7 * 86400 and to and actual):
            continue
        key = cell(to)
        reason = obs.get("reason")
        # Even a within-tolerance completion interrupts a sequence of timeouts.
        # It need not be proof that the villager walked or reached this exact block.
        if receipt.status == "completed" and obs.get("measuredArrival") is True and math.dist(actual, to) <= WALK_TOLERANCE:
            arrived[key] = max(at, arrived.get(key, 0))
        if (receipt.status == "completed" and obs.get("measuredArrival") is True and math.dist(actual, to) <= 1
                and obs.get("alreadyInRange") is not True and obs.get("positionChanged") is not False):
            kind = "reached"
        elif (receipt.status == "rejected" and obs.get("measuredArrival") is False
              and obs.get("effectsApplied") is False and reason in ("target_feet_blocked", "target_head_blocked")
              and point(obs.get("target")) == to):
            kind = "occupied"
        elif receipt.status == "failed" and obs.get("measuredArrival") is False and reason == "timeout":
            kind = "slow"
            # A repeated failure is local to this approach. Keep distinct request
            # IDs and ignore an isolated timeout, position changes or a later arrival.
            if (0 <= now - at / 1000 <= 1800 and math.dist(actual, here) < .25
                    and math.dist(actual, to) > WALK_TOLERANCE):
                stalled.setdefault(key, {})[receipt.request_id] = at
        else:
            continue
        if WALK_TOLERANCE < math.dist(here, actual) <= 14 and abs(actual[1] - here[1]) <= 2:
            feet.setdefault(cell(actual), {})[receipt.request_id] = (at, actual)
        if key == cell(here) or math.dist(to, here) > 32:
            continue
        previous = known.get(key)
        if previous is None or at > previous[0]:
            known[key] = [at, kind, to, actual, 1]
        elif previous[1] == kind and previous[0] - at <= 6 * 3600_000:
            previous[4] += 1
    proven, avoid, retry = [], [], []
    for key, (at, kind, to, actual, count) in known.items():
        distance = math.dist(here, to)
        if kind == "reached":
            if WALK_TOLERANCE < distance <= 16 and abs(here[1] - to[1]) <= 3:
                proven.append((distance, -at, to))
            continue
        # A timeout is not proof that a cell is obstructed. The previous
        # arrival might even have missed a server deadline by one tick.
        if kind == "slow":
            attempts = [t for t in stalled.get(key, {}).values() if t > arrived.get(key, 0)]
            if (len(attempts) >= 2 and at == max(attempts)
                    and now - at / 1000 < STALLED_ROUTE_SECONDS):
                retry.append((distance, -at, key))
            continue
        ttl = 900 if count == 1 else 7200
        if 0 <= now - at / 1000 < ttl:
            avoid.append((distance, -at, key))
    # A villager can get within a block of a counter without ever reaching
    # the counter itself. Offer observed footing, never credit it as arrival.
    standing = []
    for key, reports in feet.items():
        if key in known or len(reports) < 2:
            continue
        moment, pos = max(reports.values())
        if moment - min(r[0] for r in reports.values()) < 5000:
            continue
        standing.append((math.dist(here, pos), -moment, pos))
    native = snapshot.raw.get("protocol") == "qiandengji-villager-body/v1" and snapshot.raw.get("canAct") is True
    if not (proven or avoid or standing or retry or native):
        return None
    return {"dimension": world, "reached": [list(row[2]) for row in sorted(proven)[:6]],
            "seenStanding": [list(row[2]) for row in sorted(standing)[:3]],
            **({"arrivalTolerance": WALK_TOLERANCE} if native else {}),
            **({"retryLaterCells": [list(row[2]) for row in sorted(retry)[:6]]} if retry else {}),
            "avoidCells": [list(row[2]) for row in sorted(avoid)[:12]]}


def avoid_route(routes, snapshot, args):
    target = point(args)
    if not (routes and target and fresh(snapshot, time.time()) and not snapshot.raw.get("instanceId")
            and routes.get("dimension") == snapshot.dimension
            and args.get("dimension", snapshot.dimension) == snapshot.dimension):
        return False
    key = list(cell(target))
    origin = point(snapshot.position)
    if routes.get("arrivalTolerance") == WALK_TOLERANCE and origin and math.dist(origin, target) <= WALK_TOLERANCE:
        return True
    return key in routes.get("avoidCells", ()) or key in routes.get("retryLaterCells", ())


def _text_candidates(snapshot):
    if not fresh(snapshot, time.time()):
        return None
    near = snapshot.raw.get("nearbyPlayers")
    if not isinstance(near, list):
        return None
    # Older servers report only proximity. Never infer a refusal from missing data.
    return [row for row in near if not isinstance(row, dict) or row.get("canHearNearbyText") is not False]


def nearby_villager_listener(snapshot):
    candidates = _text_candidates(snapshot)
    if not candidates:
        return False
    # Keep raw presence intact for pathfinding, safety and addressed replies.
    return nearby_maid_listener(snapshot.model_copy(update={"raw": {**snapshot.raw, "nearbyPlayers": candidates}}))


def no_villager_audience(snapshot):
    return _text_candidates(snapshot) == []


def audience_scene(snapshot):
    """Local-only key. New listeners, intervening motion, injury or a new threat cancel a failed warning."""
    if not fresh(snapshot, time.time()) or not (pos := point(snapshot.position)):
        return None
    if not snapshot.max_health or snapshot.health is None or snapshot.health < snapshot.max_health:
        return None
    near = _text_candidates(snapshot)
    threats = snapshot.raw.get("hostilesNearby")
    if not isinstance(near, list) or not near or not isinstance(threats, list):
        return None
    people = []
    for player in near:
        if (not isinstance(player, dict) or not isinstance(player.get("uuid"), str)
                or not (xyz := point(player.get("position"))) or player.get("dimension") != snapshot.dimension):
            return None
        people.append((player["uuid"], cell(xyz), player.get("canHearNearbyText") is True))
    if not all(isinstance(row, dict) and isinstance(row.get("id"), str) for row in threats):
        return None
    return (snapshot.dimension, cell(pos), tuple(sorted(people)), tuple(sorted(row["id"] for row in threats)))


def refused_warning(journal, body_id, intent):
    for request, summary in intent.action_receipts.items():
        if summary.get("verb") != "chat":
            continue
        receipt = journal.receipt(body_id, request)
        if not receipt or not receipt.terminal or receipt.request_id != request or receipt.status != "failed":
            continue
        envelope = receipt.data if isinstance(receipt.data, dict) else {}
        reply = envelope.get("reply")
        native = reply.get("receipt") if isinstance(reply, dict) else None
        if (envelope.get("villagerAction") == "speak" and isinstance(native, dict)
                and native.get("bodyId") == body_id and native.get("operationId") == request
                and native.get("action") == "speak" and native.get("status") == "failed"
                and native.get("terminal") is True and isinstance(native.get("data"), dict)
                and native["data"].get("reason") == "no_eligible_listener"):
            return True
    return False
