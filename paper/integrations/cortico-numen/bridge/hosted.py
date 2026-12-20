"""Stdio adapter for Cortico. Imports the server's existing fenced Numen driver."""
from __future__ import annotations

import asyncio
import json
import re
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from fenced_walk import CorticoHostedPort as HostedMcpPort, UnresolvedColumns, _stop, HOSTED_STOP, lease
from minecraft_skills import bounded_goto_code, goto_scene, lease_digest
from agent_mc_harness.body.numen import measured_attack, measured_inventory
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import BodyAction, Scope

from backpack import backpack_intent, make_backpack, project_backpack, read_backpack
from container_view import CONTAINER, validate_container
from gameplay import RECYCLE_NEXT, command_display, gameplay_receipt, make_action
from goal_attempts import GUILD_SLOT, RECYCLE_SALE, RECYCLE_SLOT, GoalAttempts, SHOP_BROKE_GOAL, slot_goal
from progression_gate import ProgressGate, inspect_progress, progression_intent
from team_travel import TEAM_GOAL, structured_command, team_travel
from tracked_travel import pending_head, recent_pending, project_travel, read_travel, skipped_travel, tracked_command, travel_target
from trade_view import TRADE, validate_trade
from minecraft_skills import DIRECT_WALK, NATIVE_SKILLS, SEQUENCE, SkillSequence, SkillsBody, validate_column
from recovery import Control
from craft_fence import CRAFT, craft_conflict, independent_recipe, stopped_recipe, unresolved
from meal_read import finished_meal_read, inspection, reconcile_finished_meal
from speech_gate import NearbySpeech
from voice import make_voice_action, project_incoming_chat, project_incoming_voice, project_voice_receipt


DIRECT = {"inventory", "move", "attack", "equip", "chat", "stop", "command"}
NATIVE = {"nourish", "survey", CONTAINER, TRADE}
GAMEPLAY = {"adventure_query", "adventure_action", "craft_torches", "craft", "use_item", "skills", "cast"}
REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{8,48}")
RECEIPT_READ_STATES = frozenset({
    "recovering", "transport_recovering", "receipt_recovery_pending", "receipt_recovery_unavailable",
})


async def read_original_during_recovery(body, body_id, action):
    """Read one registered, single native request without acquiring control."""
    skill = action.verb == "native" and action.name in NATIVE_SKILLS
    direct = action.verb in DIRECT - {"stop"} and action.name in {None, DIRECT_WALK, "svc"}
    if not (skill or direct) or travel_target(action) is not None or backpack_intent(action) is not None:
        return None
    port = body.port
    if port.body != body_id:
        return None
    try:
        async with asyncio.timeout(3), port._mcp_session() as session:
            native = await port._request(session, "result", id=action.request_id)
        raw = port.mapped(native, action.request_id)
    except Exception:
        # The seat may be absent or the original receipt may not exist yet.
        return None
    if raw.status in {"accepted", "unknown"}:
        return None
    if skill:
        return body.skill_receipt(action, raw, action.request_id, recovered=True)
    if action.verb == "attack":
        raw = measured_attack(raw)
    elif action.verb == "inventory":
        raw = measured_inventory(raw)
    return gameplay_receipt(action, body.receipt(
        action.request_id, action.verb, raw.status, raw.text[:4000], execution_id=raw.execution_id, data=raw.data,
    ), body_id)


def column_receipt(action, view):
    """Keep the original status intact, including accepted, interrupted and unknown."""
    return {**view, "columnTarget": {**action.args, "radius": 2},
            "evidenceScope": "horizontal_approach_only",
            "nextCheck": ("Verify actual position and survey the entrance. Check guild status for interior credit."
                          if view.get("terminal") is True and view.get("status") == "completed"
                          else "Keep the original ID. Never infer arrival, retry or poll on each tick. Await new evidence.")}


def send(value):
    print(json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False), flush=True)


class JournaledSkillsBody(SkillsBody):
    """Bridge measured background results to the journal on the existing inbox poll."""
    after_poll = None

    def watch_native(self, action, receipt):
        if not ((action.verb == "attack" and not action.name)
                or (action.verb == "native" and action.name == "nourish" and not action.args)):
            return
        rid = action.request_id
        if (not rid or receipt.request_id != rid or receipt.verb != action.verb or receipt.terminal
                or receipt.status != "accepted" or not receipt.execution_id or receipt.retry_allowed
                or not isinstance(receipt.data, dict) or receipt.data.get("id") != rid):
            return
        port = self.port
        row = port.ledger.get(rid, port.task_connection)
        if (not row or row["execution_id"] != receipt.execution_id
                or row["data"].get("connection") != port.task_connection or not row["data"].get("fingerprint")):
            return
        if not hasattr(self, "pending_native"):
            self.pending_native = {}
        if len(self.pending_native) < 16:
            self.pending_native[rid] = (port, action, receipt, row["data"])

    async def poll_once(self):
        count = await super().poll_once()
        if getattr(self, "pending_native", None) and self.after_poll:
            await self.after_poll()
        return count


async def settle_native_head(body, journal, body_id):
    """No polling RPC, redispatch or inferred effect. Consume only locally final tasks."""
    port = body.port
    fence = lease(port)
    if (not fence or port.body != body_id or port.ledger.body != body_id
            or port.action_journal is not journal):
        return
    watches = body.pending_native
    for rid, (source, action, original, identity) in tuple(watches.items()):
        if (source is not port or identity.get("connection") != port.task_connection
                or journal.receipt(body_id, rid) != original or journal.action(body_id, rid) != action):
            watches.pop(rid, None)
            continue
        saved = port.ledger.get(rid, port.task_connection)
        if (not saved or saved["data"] != identity or saved["execution_id"] != original.execution_id
                or saved["status"] not in ("completed", "failed", "cancelled", "rejected")):
            continue
        # result() returns the terminal local row before considering any RPC.
        # Keep the adapter's item deltas and no-target handling. An unmeasured
        # meal stays unconfirmed and is never polled repeatedly.
        watches.pop(rid, None)
        body.restore_request(action)
        final = await body.result(rid)
        if (body.port is port and lease(port) == fence and final.request_id == rid
                and final.verb == original.verb and final.execution_id == original.execution_id
                and final.terminal and not final.retry_allowed and final.status != "unknown"
                and (final.status == saved["status"] or (saved["status"] == "completed" and final.status == "failed"))
                and journal.receipt(body_id, rid) == original and journal.action(body_id, rid) == action
                and port.ledger.get(rid, port.task_connection) == saved):
            journal.settle(body_id, final)


def load_body(file):
    config = json.loads(Path(file).read_text(encoding="utf-8-sig"))
    for key in ("bodyId", "ownerId", "name", "serverId", "endpoint", "tokenFile", "journalDirectory"):
        if not isinstance(config.get(key), str) or not config[key].strip():
            raise ValueError(f"missing_{key}")
    store = Path(config["journalDirectory"])
    if not store.is_absolute():
        raise ValueError("journal_directory_must_be_absolute")
    journal = ActionJournal(store / "cortico-actions.sqlite3")
    return config, journal, JournaledSkillsBody(
        HostedMcpPort(config, action_journal=journal),
        scope=Scope(realm=config["serverId"], account=config["ownerId"], agent="cortico", character=config["bodyId"]),
        name=config["name"], owner_id=config["ownerId"], server_id=config["serverId"],
        result_poll_seconds=0, item_use_ids=tuple(config.get("itemUseIds", [])),
        adventure_partner=config.get("adventurePartner"),
    )


def single_waypoint(steps, *, allow_radius=False):
    """Do not infer a footprint for relative, mutable or multi-step paths."""
    if not isinstance(steps, list) or len(steps) != 1 or not isinstance(steps[0], dict):
        return None
    step = steps[0]
    at = step.get("at")
    if (step.get("skill") != "goto" or step.get("walkOnly") is not True
            or set(step) - {"skill", "at", "walkOnly", "dimension", "radius"}
            or ("radius" in step and (not allow_radius or type(step["radius"]) is not int
                                      or not 1 <= step["radius"] <= 4))
            or not isinstance(at, list) or len(at) != 3
            or not all(type(v) is int and abs(v) <= 30_000_000 for v in at)):
        return None
    if "dimension" in step and (not isinstance(step["dimension"], str) or len(step["dimension"]) > 128
                                or not re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", step["dimension"])):
        return None
    return step


def stopped_waypoint(port, parent):
    """Retire only occupancy. Never settle a stored arrival from a later position."""
    import hashlib
    import sqlite3
    try:
        if not lease(port) or not parent or port.body != port.ledger.body:
            return None
        journal, body, db = port.action_journal, port.body, port.ledger.db
        action, saved = journal.action(body, parent), journal.receipt(body, parent)
        if (action.request_id != parent or action.name != SEQUENCE or action.verb != "native"
                or saved.request_id != parent or saved.verb != SEQUENCE or saved.terminal or saved.retry_allowed
                or saved.status != "unknown" or saved.data["reason"] not in {
                    "arrival_position_unverified", "step_not_verified"}
                or saved.data["steps_completed"] != 0 or len(saved.data["outcomes"]) != 1):
            return None
        step = single_waypoint(action.args["steps"])
        entry = saved.data["outcomes"][0]
        rid = "csk_" + hashlib.sha256(f"{parent}:1".encode()).hexdigest()[:36]
        delayed = saved.data["reason"] == "step_not_verified"
        if (not step or entry["request_id"] != rid or entry["status"] != ("accepted" if delayed else "unknown")
                or entry["dimension"] != step.get("dimension", entry["dimension"]) or "arrival" in entry):
            return None
        child, rec = journal.action(body, rid), journal.receipt(body, rid)
        if (child.request_id != rid or child.verb != "move" or child.name or rec.request_id != rid
                or rec.verb != "move" or not rec.terminal or rec.status != "completed" or rec.retry_allowed
                or not SkillSequence._matches_walk(step, entry, child, rec)):
            return None
        # Skill walks retain the wire fingerprint of the first driver.
        code = bounded_goto_code(child.args, legacy=True)
        signature = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        boot = rec.data["connection"]
        if (not boot or ":" in boot or rec.data != {"connection": boot, "fingerprint": signature}
                or port.cfg["bodyId"] != body):
            return None
        if delayed:
            # Walk-only actions have no inventory/terrain effect. Require the
            # original command in both ledgers, a terminal child, and the exact
            # issuing lease. No later position can prove an earlier arrival.
            native = port.ledger.get(rid, boot)
            if (not native or native["status"] != "completed" or native["data"] != rec.data
                    or native["text"][:4000] != rec.text or rec.execution_id not in (None, native["execution_id"])):
                return None
            task = native["execution_id"]
            if task is not None and (not re.fullmatch(r"t[0-9]+", task) or db.execute(
                    "SELECT COUNT(*) FROM calls WHERE body=? AND epoch=? AND task=?",
                    (body, boot, task)).fetchone()[0] != 1):
                return None
            # First window starts at epoch 2. halt rotates the task connection.
            # Reconstruct subsequent generations from their confirmed stop.
            generation = lease_digest(port.cfg, boot, 2)
            if entry["generation"] != generation:
                prior = db.execute(
                    "SELECT c.id,c.epoch,c.status,s.boot,s.pause_epoch,s.pause_confirmed "
                    "FROM calls c LEFT JOIN hosted_stops s ON s.id=c.id WHERE c.body=? "
                    "AND c.fingerprint=? AND c.rowid < (SELECT rowid FROM calls WHERE id=?) "
                    "ORDER BY c.rowid DESC LIMIT 1", (body, HOSTED_STOP, rid)).fetchone()
                last_stop = _stop(port, prior)
                if not last_stop or entry["generation"] != lease_digest(port.cfg, last_stop[0], last_stop[1]+1):
                    return None
            if boot == port.task_connection and entry["generation"] != lease_digest(port.cfg, port.boot, port.epoch):
                return None
            seq = journal.db.execute("SELECT id FROM dispatch WHERE body=? AND rowid >= "
                                     "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid LIMIT 2",
                                     (body, body, parent)).fetchall()
            return step["at"] if seq == [(parent,), (rid,)] else None
        if boot in (port.boot, port.task_connection) or rec.execution_id is not None:
            return None
        window = db.execute("SELECT id,epoch,status,task,fingerprint FROM calls WHERE body=? AND rowid >= "
                            "(SELECT rowid FROM calls WHERE body=? AND id=?) ORDER BY rowid LIMIT 2",
                            (body, body, rid)).fetchall()
        if len(window) != 2 or window[0] != (rid, boot, "completed", None, signature):
            return None
        stopid, stamp, status, task, kind = window[1]
        fence = db.execute("SELECT boot,pause_epoch,pause_confirmed FROM hosted_stops WHERE id=?", (stopid,)).fetchone()
        if (not fence or task or kind != HOSTED_STOP
                or _stop(port, (stopid, stamp, status, *fence)) != (boot, 3)):
            return None
        seq = journal.db.execute("SELECT id FROM dispatch WHERE body=? AND rowid >= "
                                 "(SELECT rowid FROM dispatch WHERE body=? AND id=?) ORDER BY rowid LIMIT 3",
                                 (body, body, parent)).fetchall()
        if seq == [(parent,), (rid,), (stopid,)]:
            return step["at"]
    except (KeyError, AttributeError, TypeError, ValueError, IndexError, RuntimeError, sqlite3.Error):
        return None


def local_step(target, waypoint, scene):
    """Only a short absolute walk on the observed floor has a bounded 3-D footprint."""
    if not scene or not single_waypoint([waypoint]):
        return None
    world = target.get("dimension")
    if not world or scene.get("dimension") != world or waypoint.get("dimension", world) != world:
        return None
    x, y, z = waypoint["at"]
    a, b, c = scene["block"]
    if ((x, z) == (target["x"], target["z"]) and abs(y - b) <= 1
            and 0 < max(abs(a - x), abs(c - z)) <= 4):
        return b, y


def landing_conflict(target, landings, *, waypoint=None, scene=None, radius=0):
    floors = local_step(target, waypoint, scene)
    for parent, (x, y, z) in landings.items():
        if max(abs(target["x"] - x), abs(target["z"] - z)) <= 4 + radius:
            if not floors or min(abs(f - y) for f in floors) <= 4:
                return parent


def fresh_scene(body, observed, world, started):
    now = datetime.now(timezone.utc)
    if (started <= observed.sampled_at <= now and (now - started).total_seconds() <= 3
            and body.observation_scope(observed)["worldKey"] == world):
        return goto_scene(observed)


async def serve(file):
    config, journal, body = load_body(file)
    body_id = config["bodyId"]
    events, unsubscribe = body.events(maxsize=128)
    tasks: set[asyncio.Task] = set()
    event_task = control_task = social_task = None
    actions_in_flight = set()
    columns = UnresolvedColumns(journal, body_id)
    stopped_levels = {}
    landings = {}
    # Rebuild the target deny-list from the original journal on each lease.
    def restore_landings():
        landings.clear()
        for parent, in journal.db.execute(
                "SELECT id FROM dispatch WHERE body=? AND json_extract(receipt,'$.status')='unknown' "
                "AND json_extract(receipt,'$.data.reason') IN ('arrival_position_unverified','step_not_verified')",
                (body_id,)):
            if at := stopped_waypoint(body.port, parent):
                landings[parent] = at

    def publish_control(frame):
        if frame.get("control") == "ready" and frame.get("body") == body_id:
            stopped_levels.clear()
            restore_landings()
            frame = {**frame, "pendingColumns": columns.restore()}
        send(frame)

    control = Control(body, config, journal, actions_in_flight, publish_control)
    dialogue_floor_ms = time.time_ns() // 1_000_000
    speech = NearbySpeech(config)

    def owns_social_body():
        if control.state() != "ready":
            return False
        marker_path = config.get("handoffFile")
        if not marker_path:
            return True
        try:
            marker = json.loads(Path(marker_path).read_text(encoding="utf-8-sig"))
            until = marker.get("until")
            now = time.time()
            return (marker.get("bodyId") == body_id and marker.get("ownerId") == config["ownerId"]
                    and type(until) in (int, float) and now < until <= now + 180)
        except (OSError, ValueError, AttributeError):
            return False

    social = None
    if "socialDirectory" in config:
        from social import SocialDialogue

        social = SocialDialogue(Path(config["socialDirectory"]), body_id, owns_body=owns_social_body)

    async def forward_social():
        while True:
            for event in social.scan():
                speech.interrupt()
                send({"event": event})
            await asyncio.sleep(0.8)

    @contextmanager
    def in_flight():
        task = asyncio.current_task()
        actions_in_flight.add(task)
        try:
            yield
        finally:
            actions_in_flight.discard(task)

    attempts = GoalAttempts(journal, body_id)
    progression = ProgressGate(journal, body_id)
    skills = SkillSequence(body, journal, body_id, control, in_flight, send, attempts=attempts)

    def saved_action(rid):
        row = journal.db.execute("SELECT action FROM dispatch WHERE body=? AND id=?", (body_id, rid)).fetchone()
        return BodyAction.model_validate_json(row[0]) if row else None

    def receipt_view(action, receipt):
        view = receipt if isinstance(receipt, dict) else receipt.model_dump(mode="json")
        data = view.get("data")
        if action.verb == "chat":
            return project_voice_receipt(view)
        if isinstance(data, dict) and data.get("kind") in {"tracked_travel_gate", "guild_slot_gate", "recycle_gate", "trade_gate"}:
            return {**view, "reason": data["reason"], "dispatch_skipped": True,
                    "retry_allowed": False,
                    "previous_request_id": data["previousRequestId"], "next_safe_read": data["nextSafeRead"],
                    "next_safe_args": data["nextSafeArgs"]}
        if action.name == DIRECT_WALK and action.args.get("column") is True:
            return column_receipt(action, view)
        output = command_display(action, view, body_id)
        if action.verb == "command":
            from objective_evidence import live_objectives
            live = live_objectives(action, view, body_id, config["serverId"])
            if live:
                output = {**output, "objectiveFrame": live}
        return output

    def settle_once(receipt, *, team=False):
        # The result tool and duplicate-goal reconciliation may finish out of order.
        latest = journal.receipt(body_id, receipt.request_id)
        if latest and latest.terminal and latest.status != "unknown":
            return latest
        if team and receipt.terminal:
            # Count from the first confirmed result, never from an old result
            # read or an overlapping attempt that did not leave this process.
            previous = attempts.original(TEAM_GOAL)
            if previous and previous[0] == receipt.request_id:
                attempts.remember(TEAM_GOAL, receipt.request_id)
        journal.settle(body_id, receipt)
        return receipt

    async def on_poll():
        if not actions_in_flight and not skills.busy and owns_social_body():
            with in_flight():
                await settle_native_head(body, journal, body_id)

    body.after_poll = on_poll

    async def forward():
        while True:
            event = await events.get()
            if event.data.get("nativeKind") == "qd_npc_dialogue":
                project = project_incoming_voice if event.data.get("channel") == "voice" else project_incoming_chat
                dialogue = project(event, body_id)
                if (dialogue is not None and event.data["occurredAt"] >= dialogue_floor_ms
                        and control.state() == "ready" and not journal.handled(body_id, dialogue["eventId"])):
                    journal.listen(body_id, [dialogue["eventId"]], "cortico-game-dialogue")
                    speech.interrupt()
                    send({"event": dialogue})
                continue
            if event.kind in {"chat", "whisper", "dialogue", "death", "respawn", "connection", "dimension"}:
                speech.interrupt()
            if event.kind in {"chat", "whisper", "dialogue", "death", "respawn", "connection"}:
                send({"event": event.model_dump(mode="json", include={"kind", "at", "text"})})

    async def handle(message):
        if message.get("op") == "act" and message.get("verb") in ("voice", "chat"):
            # Serialize only these two aliases. Stop, status and result stay interruptible.
            arrived = speech.clock()
            async with speech.lock:
                return await dispatch(message, arrived)
        return await dispatch(message)

    travel_check = None

    async def refresh_travel(*, attached=False):
        """Reconcile the journal head before blaming a previously stopped walk."""
        nonlocal travel_check
        if actions_in_flight or skills.busy or not owns_social_body():
            return
        port = body.port
        def candidate():
            head = pending_head(journal, body_id, attempts, port=port)
            if head is None and attached:
                return recent_pending(journal, body_id, attempts, time.time())
            return head

        pair = candidate()
        if not pair:
            return
        action, _, _ = pair
        generation = lease(port)
        if not generation or port.body != body_id or port.action_journal is not journal:
            return
        key = (generation, action.request_id)
        now = time.monotonic()
        count = 0
        if travel_check and travel_check[0] == key:
            _, count, earliest = travel_check
            if count >= 3 or now < earliest:
                return
        travel_check = key, count + 1, now + (5 if not count else 20)

        def current():
            return (body.port is port and generation == lease(port) and owns_social_body()
                    and not skills.busy and not actions_in_flight
                    and candidate() == pair)

        try:
            from fenced_walk import native_idle
            if not await native_idle(port, generation) or not current():
                return
            with in_flight():
                async with asyncio.timeout(4):
                    result = await read_travel(body, body_id, action, strict=True)
            if result is not None and current():
                settle_once(result)
        except (TimeoutError, RuntimeError, ValueError, KeyError, TypeError, OSError, OverflowError):
            return  # Preserve the exact pending receipt. A manual original-ID lookup remains possible.

    async def refresh_walk():
        if skills.busy or actions_in_flight or not owns_social_body():
            return
        port = body.port
        if columns.pending:
            with in_flight():
                checked = await columns.recheck_after_stop(port)
            if checked and body.port is port and owns_social_body():
                # Only a current native idle sample may pin a level for a new target.
                sample = await columns.idle(port)
                if sample and body.port is port and owns_social_body():
                    stopped_levels[checked] = sample["worldKey"]
        parent = skills.latest
        if not parent or skills.state().get("status") != "unknown":
            return
        if parent not in landings:
            with in_flight():
                await skills.reconcile_last_walk()
        if at := stopped_waypoint(body.port, parent):
            landings[parent] = at

    async def idle_sample(read=None):
        await refresh_travel()
        await refresh_walk()
        from autonomy import idle_owned_body
        def locally_idle():
            # A stopped recipe only clears the local occupancy check. Every
            # independent dispatch still needs fresh native idle on this lease.
            stopped = None
            if (skills.latest and skills.state().get("status") == "unknown"
                    and (stopped_recipe(body.port, skills.latest)
                         or (read is not None and control.state() == "ready"
                             and finished_meal_read(body.port, skills.latest, read))
                         or (skills.latest in landings
                             and stopped_waypoint(body.port, skills.latest) == landings[skills.latest]))):
                stopped = skills.latest
            return idle_owned_body(owns_social_body, actions_in_flight, skills, journal, body_id,
                                   checked_columns=columns.pending, stopped_parent=stopped)
        if not locally_idle():
            return None
        port = body.port
        if (read is not None and control.state() == "ready"
                and finished_meal_read(port, skills.latest, read)):
            evidence = await columns.inspection_idle(port)
        else:
            evidence = await columns.idle(port)
        if evidence and body.port is port and locally_idle():
            return evidence

    async def unavailable_walk(rid, *, target=None, sequence=False, waypoint=None, inspection_read=None):
        await refresh_walk()
        pending = next(columns.outstanding(), None)
        # Keep the same native gate even when there is no unfinished walk.
        craft = unresolved(journal, body_id) if not pending and skills.state().get("status") == "unknown" else ()
        unverified = skills.latest if skills.state().get("status") == "unknown" else None
        if not pending and not craft and not landings and not unverified:
            return None
        held = next(iter(landings), None)
        # Check the whole permitted destination, including radius. A radius
        # never qualifies for the exact local-step (different floor) exception.
        radius = waypoint.get("radius", 0) if waypoint else 0
        conflict = ((columns.conflict(target, radius=radius) or landing_conflict(target, landings, radius=radius))
                    if target is not None else ((pending or held) if sequence else None))
        evidence = None
        if not conflict:
            # Never transfer a read-only proof to a movement or sequence.
            read = inspection_read if not (target or sequence or waypoint) else None
            evidence = await idle_sample(read)
        elif (waypoint and not radius and target and conflict in landings and not columns.conflict(target)
              and not skills.busy and not actions_in_flight and owns_social_body()):
            # Never infer altitude for an unresolved column. Keep the native
            # idle check separate from the fresh, lease-bound pose.
            port = body.port
            fence = lease(port)
            if fence:
                started = datetime.now(timezone.utc)
                try:
                    with in_flight():
                        observed = await body.snapshot()
                    idle = await idle_sample()
                    if idle and body.port is port and fence == lease(port) and not columns.conflict(target):
                        scene = fresh_scene(body, observed, target["dimension"], started)
                        if scene and not landing_conflict(target, landings, waypoint=waypoint, scene=scene):
                            evidence = idle
                except (ValueError, TypeError, AttributeError, KeyError, RuntimeError, OSError, OverflowError):
                    pass  # Unavailable position proof retains the original exclusion.
        if evidence and (target is None or target["dimension"] == evidence["worldKey"]):
            return None
        trip = pending_head(journal, body_id, attempts) if not conflict and not unverified else None
        if trip:
            original = trip[0].request_id
            return {"request_id": rid, "status": "rejected", "terminal": True, "dispatch_skipped": True,
                    "reason": "original_action_still_unverified", "retry_allowed": False,
                    "original_request_id": original, "next_safe_read": "numen_result",
                    "next_safe_args": {"requestId": original},
                    "nextCheck": "请只查这笔原传送的结果，不要重发移动。"}
        return {"request_id": rid, "status": "rejected", "terminal": True, "dispatch_skipped": True,
                "reason": "original_action_still_unverified", "retry_allowed": False,
                "original_request_id": conflict or unverified or pending or held or craft[0],
                "nextCheck": "勿重试或换编号。保留原单，等新回执或控制变化。可以整理现有记录和计划。"}

    async def dispatch(message, arrived=None):
        op = message.pop("op", None)
        if op == "recovery_check":
            evidence = await idle_sample()
            if not evidence:
                return {"idle": False}
            # Refresh the dispatch pin only after validating every outstanding
            # stop and a fresh native level. A missing original lookup cannot
            # acquire a stop from this path.
            for rid in columns.outstanding():
                if rid in stopped_levels:
                    stopped_levels[rid] = evidence["worldKey"]
            from objective_evidence import read_objective_evidence
            released = [dict(requestId=rid, at=at, effects="unknown", state="released")
                        for rid, at in reversed(landings.items())
                        if stopped_waypoint(body.port, rid) == at][:64]
            return {"idle": True, "idleWork": evidence, "releasedWaypoints": released,
                    "history": read_objective_evidence(journal, body_id, config["serverId"])}
        if op in {"skill_submit", "skill_status"}:
            rid = message.get("request_id")
            if rid is not None and (not isinstance(rid, str) or not REQUEST_ID.fullmatch(rid)):
                raise ValueError("invalid_request_id")
            if op == "skill_status":
                return await skills.read_back(rid)
            if rid is None:
                raise ValueError("invalid_request_id")
            if actions_in_flight and not skills.busy:
                return {"request_id": rid, "status": "rejected", "reason": "body_busy"}
            steps = message.get("steps")
            saved = saved_action(rid)
            waypoint = single_waypoint(steps, allow_radius=True)
            pending = tuple(columns.outstanding()) if waypoint else ()
            pinned = recipe_check = None
            if saved is not None and saved.name == SEQUENCE and waypoint and "dimension" not in waypoint:
                # An exact retry may omit the world that this bridge pinned on
                # first submission. Reuse only the same stored request.
                previous = single_waypoint(saved.args.get("steps"), allow_radius=True)
                if previous and previous == dict(waypoint, dimension=previous.get("dimension")):
                    steps = [previous]
            if saved is None and isinstance(steps, list):
                if blocked := craft_conflict(journal, body_id, rid, steps=steps):
                    child = blocked["original_request_id"]
                    port = body.port
                    generation = lease(port)
                    if (not generation or not independent_recipe(port, child, steps)
                            or not await idle_sample() or body.port is not port or lease(port) != generation):
                        return blocked
                    recipe_check = (port, generation, child)
                moves = any(isinstance(s, dict) and s.get("skill") == "goto" for s in steps)
                target = None
                if waypoint:
                    await refresh_walk()
                if waypoint and (pending or landings):
                    # Compare against *every* original column. The current level
                    # must agree with the result read and an independent idle
                    # sample. Never project the requested Y onto a column walk.
                    if pending:
                        world = stopped_levels.get(pending[0])
                    else:
                        # Even with no 2-D walks, pin the level before checking
                        # an independent 3-D target against a retired landing.
                        idle = await idle_sample()
                        world = idle.get("worldKey") if idle else None
                    if (world and waypoint.get("dimension", world) == world
                            and all(stopped_levels.get(key) == world for key in pending)):
                        x, _, z = waypoint["at"]
                        target = dict(x=x, z=z, dimension=world, column=True)
                        steps = [dict(waypoint, dimension=world)]
                        pinned = (body.port, body.port.generation(), world, tuple(landings))
                if blocked := await unavailable_walk(rid, target=target, sequence=moves, waypoint=waypoint):
                    return blocked

            def can_submit():
                if recipe_check:
                    checked_port, fence, pending_child = recipe_check
                    if (body.port is not checked_port or not owns_social_body() or actions_in_flight
                            or skills.busy or lease(checked_port) != fence
                            or not independent_recipe(checked_port, pending_child, steps)):
                        return False
                if pinned:
                    port, generation, world, anchors = pinned
                    if (port is not body.port or generation != port.generation() or not owns_social_body()
                            or anchors != tuple(landings)
                            or tuple(columns.outstanding()) != pending
                            or any(stopped_levels.get(key) != world for key in pending)):
                        return False
                return not actions_in_flight or skills.busy

            speech.interrupt()
            return await skills.submit_with_read_back(rid, steps, can_submit=can_submit)
        if op in {"social_reply", "social_result"}:
            if social is None:
                return {"status": "rejected", "reason": "social_dialogue_not_configured", "terminal": True}
            conversation = message.get("conversation_id")
            if op == "social_result":
                return social.result(conversation)
            speech.interrupt()
            return social.answer(conversation, message.get("text"), message.get("mode"))
        if op == "status":
            state = control.state()
            snapshot = None
            if state == "ready":
                try:
                    with in_flight():
                        snapshot = body.public_snapshot(await body.snapshot())
                except Exception as error:
                    if control.state() != "transport_recovering" and str(error) != "HOSTED_TRANSPORT_RECOVERING":
                        raise
                state = control.state()
                if state != "ready":
                    snapshot = None
            return {"body": body_id, "name": config["name"], "control": state,
                    "snapshot": snapshot, "health": body.health().model_dump(mode="json")}
        if op == "catalogue":
            caps = body.capabilities()
            return {"control": control.state(), "itemUseIds": list(body.item_use_ids),
                    "gameplay": [item.model_dump(mode="json") for item in caps.native_actions
                                 if item.name in {"adventure_query", "adventure_action", "craft"}]}
        rid = message.get("request_id")
        if not isinstance(rid, str) or not REQUEST_ID.fullmatch(rid):
            raise ValueError("invalid_request_id")
        if op == "result":
            original = journal.receipt(body_id, rid)
            action = saved_action(rid)
            if action is None or action.request_id != rid:
                raise ValueError("request_id_not_found")
            if action.name == SEQUENCE:
                return await skills.read_back(rid)
            if original and original.terminal and original.status != "unknown":
                return receipt_view(action, original)
            state = control.state()
            if state != "ready":
                if state in RECEIPT_READ_STATES:
                    with in_flight():
                        recovered = await read_original_during_recovery(body, body_id, action)
                    latest = journal.receipt(body_id, rid)
                    if latest and latest.terminal and latest.status != "unknown":
                        return receipt_view(action, latest)
                    if recovered and recovered.terminal and recovered.status != "unknown":
                        return receipt_view(action, settle_once(recovered, team=team_travel(action)))
                    original = latest
                return {**receipt_view(action, original or
                         {"request_id": rid, "status": "unknown", "terminal": False}), "retry_allowed": False}
            with in_flight():
                if (action.name == DIRECT_WALK and original and original.status == "unknown"
                        and action.args.get("column") is True):
                    # A matching old launch + two confirmed stops is not a
                    # terminal. Never round-trip it through journal.settle().
                    stopped_levels.pop(rid, None)
                    occupancy = await columns.check_result(body.port, action, original)
                    if occupancy and owns_social_body() and journal.receipt(body_id, rid) == original:
                        stopped_levels[rid] = occupancy.get("currentWorldKey", action.args["dimension"])
                        return {**receipt_view(action, original), "walkOccupancy": occupancy,
                                "nextCheck": "原步行已停止，效果未知。不要重发或循环查单。单步绝对坐标 goto 须指定 walkOnly:true，整个到达范围与旧目标水平相隔须超过4格。"}
                if travel_target(action) is not None:
                    result = await read_travel(body, body_id, action)
                    return receipt_view(action, settle_once(result))
                if backpack_intent(action) is not None:
                    body.restore_request(action)
                    result = await read_backpack(body, body_id, action)
                else:
                    body.restore_request(structured_command(action))
                    result = gameplay_receipt(action, await body.result(rid), body_id)
                # Restoring a request in a fresh adapter can return an empty
                # unknown. Do not overwrite a durable walk fingerprint with it.
                if (action.name in (DIRECT_WALK, CRAFT) and original and not original.terminal
                        and result.status == "unknown" and original.data and (not result.data or action.name == CRAFT)):
                    result = original
                if result != original:
                    result = settle_once(result, team=team_travel(action))
            return receipt_view(action, result)
        if op != "act":
            raise ValueError("unknown_operation")
        verb = message.get("verb")
        prior = saved_action(rid)
        if verb == "voice":
            action = make_voice_action(message)
        elif verb == "backpack":
            bag_args = message.get("args")
            if not isinstance(bag_args, dict):
                raise ValueError("invalid_backpack_request")
            action = make_backpack(bag_args, rid)
        elif verb in GAMEPLAY:
            if control.state() != "ready":
                if prior is not None:
                    return {"request_id": rid, "status": "unknown", "terminal": False,
                            "text": "Body is not ready; query the original request ID.", "retry_allowed": False}
                return {"request_id": rid, "status": "rejected", "terminal": True,
                        "text": "Body is not ready; this action was not dispatched.", "retry_allowed": False}
            action = make_action(verb, message.get("args"), rid, body.capabilities())
        else:
            action = BodyAction.model_validate(message)
            if ((action.verb not in DIRECT or action.name is not None)
                    and not (action.verb == "native" and action.name in NATIVE)):
                raise ValueError("action_not_available")
            if action.name == CONTAINER:
                validate_container(action.args)
            elif action.name == TRADE:
                validate_trade(action.args)
        if action.verb == "command":
            line = action.args.get("line", "")
            if not isinstance(line, str) or len(line) > 256 or any(ord(char) < 32 for char in line):
                raise ValueError("invalid_player_command")
            words = line.split()
            if not words or words[0].lower() not in {"/mycli", "mycli"} or len(words) > 1 and words[1].lower() == "admin":
                raise ValueError("only_player_mycli_commands_are_allowed")
            if len(words) == 5 and words[1:3] == ["dungeon", "rejoin"]:
                action = action.model_copy(update={"args": {"line": line + " --json"}})
        if verb == "move" and (prior is None or prior.name == DIRECT_WALK):
            action = action.model_copy(update={"name": DIRECT_WALK})
            # Validate before comparing saved requests (True == 1 in Python).
            if "column" in action.args or "dimension" in action.args:
                validate_column(action.args)
        if prior is not None:
            if prior != action:
                raise ValueError("request_id_conflict")
            existing = journal.receipt(body_id, rid)
            return receipt_view(action, existing or
                                {"request_id": rid, "status": "unknown", "terminal": False, "retry_allowed": False})
        if blocked := craft_conflict(journal, body_id, rid, verb=verb):
            # A direct or manual-grid request must never be converted into a
            # different action. Only the normal single-step skill path can
            # distinguish a new recipe after rechecking both journals.
            if verb == "craft":
                blocked["nextCheck"] = ("查原单，不重试旧配方。若本次确实是另一种配方，"
                                        "仅可用单步 numen_do craft 指定物品，由服务端复核。")
            return blocked
        if action.verb == "native" and action.name == TRADE and (pending := attempts.pending_trades()):
            original_id = pending[0]
            skipped = body.receipt(rid, action.verb, "blocked_by_safety",
                "上次交易界面尚无确认结果。先查原编号，勿改数量重试。",
                data={"kind": "trade_gate", "reason": "native_trade_unconfirmed", "dispatchSkipped": True,
                      "previousRequestId": original_id, "nextSafeRead": "numen_result",
                      "nextSafeArgs": {"requestId": original_id}})
            attempts.record_skip(action, skipped)
            return receipt_view(action, skipped)
        target = travel_target(action)
        goal = ("travel:" + target.casefold(), 15) if target else slot_goal(action)
        team = goal == (TEAM_GOAL, 0)
        if goal is not None:
            is_shop_buy = goal[0].startswith("command:trade_shop_buy:")
            is_trade_board = goal[0].startswith("command:trade_board:")
            if is_shop_buy:
                broke = attempts.duplicate(SHOP_BROKE_GOAL, 180, rejected_only=True)
                if broke is not None:
                    original_id, _, _, retry_after_ms = broke
                    return {
                        "request_id": original_id,
                        "status": "rejected",
                        "terminal": True,
                        "reason": "insufficient_balance_cooldown",
                        "dispatch_skipped": True,
                        "retry_allowed": False,
                        "retry_after_ms": retry_after_ms,
                        "text": "Gold balance was recently 0.0; do not repeat /mycli trade shop buy. Earn gold via quests or /mycli trade recycle list, or use numen_trade with a nearby villager/Shopkeeper using emeralds.",
                        "next_safe_command": "/mycli trade recycle list",
                    }
            duplicate = attempts.duplicate(
                *goal,
                legacy_command=action.args.get("line"),
                rejected_only=(is_shop_buy or is_trade_board),
                reasons=({"trade_empty_query"} if is_trade_board else None),
            )
            if duplicate is not None:
                original_id, receipt, reason, retry_after_ms = duplicate
                original_action = saved_action(original_id)
                if goal[0].startswith((RECYCLE_SLOT, RECYCLE_SALE)):
                    data = {"kind": "recycle_gate", "reason": reason, "dispatchSkipped": True,
                            "previousRequestId": original_id, "nextSafeRead": "numen_result",
                            "nextSafeArgs": {"requestId": original_id}}
                    text = "本次未发送。只核对原请求，不要重复报价或出售。"
                    if retry_after_ms is not None:
                        data.update(reason="not_recyclable_or_protected", receipt=receipt.data["receipt"],
                                    next_safe_command=RECYCLE_NEXT)
                        text = "同槽物品此前已被拒绝。不要换数量重试，保留物品并换一个任务。"
                    skipped = body.receipt(rid, action.verb, "blocked_by_safety", text, data=data,
                                           retry_after_ms=retry_after_ms)
                    attempts.record_skip(action, skipped)
                    return receipt_view(action, skipped)
                if goal[0] == GUILD_SLOT:
                    skipped = body.receipt(rid, action.verb, "blocked_by_safety",
                        "Original guild action unconfirmed. No new command was sent. Check the original ID.",
                        data={"kind": "guild_slot_gate", "reason": reason, "dispatchSkipped": True,
                              "previousRequestId": original_id, "nextSafeRead": "numen_result",
                              "nextSafeArgs": {"requestId": original_id}})
                    attempts.record_skip(action, skipped)
                    return receipt_view(action, skipped)
                if target or team:
                    skipped = skipped_travel(action, original_id, receipt, retry_after_ms, team=team)
                    attempts.record_skip(action, skipped)
                    if (not team and retry_after_ms is None and original_action is not None
                            and control.state() == "ready" and not actions_in_flight and not skills.busy):
                        try:
                            with in_flight():
                                recovered = await read_travel(body, body_id, original_action)
                        except Exception:
                            # The refusal is durable, so a dropped read cannot turn its ID into a future write.
                            return receipt_view(action, skipped)
                        recovered = settle_once(recovered)
                        skipped = skipped_travel(action, original_id, recovered, retry_after_ms)
                        journal.settle(body_id, skipped)
                    return receipt_view(action, skipped)
                previous = receipt_view(original_action, receipt) if receipt else {
                    "request_id": original_id, "status": "unknown", "terminal": False,
                }
                next_cmd = (receipt.data or {}).get("next_safe_command") if receipt and isinstance(receipt.data, dict) else None
                if goal[0].startswith("command:guild exam start "):
                    next_cmd = "/mycli guild exam status"
                return {**previous,
                        "reason": ("same_trade_board_cooldown" if is_trade_board
                                   else ("same_rejected_command_cooldown" if is_shop_buy else reason)),
                        "dispatch_skipped": True, "retry_allowed": False, "retry_after_ms": retry_after_ms,
                        "next_safe_read": "numen_result",
                        **({"next_safe_command": next_cmd} if next_cmd else {})}
        if skills.busy and verb != "stop":
            return {"request_id": rid, "status": "rejected", "terminal": True,
                    "reason": "skill_sequence_active_use_numen_queue"}
        if control.state() != "ready":
            return {"request_id": rid, "status": "rejected", "terminal": True,
                    "text": "Body is in " + control.state() + "; this action was not dispatched.",
                    "retry_allowed": False}
        intent = progression_intent(action.args["line"]) if action.verb == "command" else None
        if intent:
            if actions_in_flight:
                return {"request_id": rid, "status": "rejected", "terminal": True,
                        "reason": "body_busy_check_existing_goal", "dispatch_skipped": True}
            with in_flight():
                skipped = await inspect_progress(body, progression, rid, intent)
            if skipped:
                return skipped
            if control.state() != "ready":
                return {"request_id": rid, "status": "rejected", "terminal": True,
                        "text": "Body is in " + control.state() + "; this action was not dispatched.",
                        "retry_allowed": False}
        scope = None
        if action.verb == "chat":
            with in_flight():
                scope = await speech.scope(body)
            if scope is None or control.state() != "ready" or skills.busy:
                speech.interrupt()
                skipped = body.receipt(rid, "chat", "blocked_by_safety",
                    "Nearby speech scope could not be verified. Nothing was dispatched.",
                    data={"kind": "speech_gate", "reason": "speech_scope_unverified",
                          "dispatchSkipped": True, "effectsApplied": False})
                attempts.record_skip(action, skipped)
                return receipt_view(action, skipped)
            skipped = speech.pair(action, scope, arrived, journal)
            if skipped:
                attempts.record_skip(action, skipped)
                return receipt_view(action, skipped)
        else:
            speech.interrupt()
        column = action.name == DIRECT_WALK and action.args.get("column") is True
        if verb != "stop":
            if blocked := await unavailable_walk(rid, target=action.args if column else None,
                                                 inspection_read=action if inspection(action) else None,
                                                 sequence=verb == "move" and not column):
                return blocked
        journal.begin(body_id, action)
        if column:
            columns.pending.add(rid)
        if scope:
            speech.remember(action, scope, arrived)
        if goal is not None:
            attempts.remember(goal[0], rid)
        with in_flight():
            if verb == "stop":
                await skills.stop()
            if target:
                result = project_travel(body_id, action, await body.act(tracked_command(body_id, action)))
                return receipt_view(action, settle_once(result))
            if backpack_intent(action) is not None:
                result = project_backpack(body_id, action, await body.act(action))
            else:
                result = gameplay_receipt(action, await body.act(structured_command(action)), body_id)
            if scope:
                data = dict(result.data) if isinstance(result.data, dict) else {}
                if data.get("worldKey", scope.world) != scope.world:
                    speech.interrupt()
                else:
                    data["speech"] = scope.reference(rid, data)
                result = result.model_copy(update={"data": data})
            result = settle_once(result, team=team)
            if result.status == "accepted":
                body.watch_native(action, result)
            if action.verb == "command" and result.status == "rejected" and isinstance(result.data, dict) and result.data.get("reason") == "insufficient_balance":
                attempts.remember(SHOP_BROKE_GOAL, rid)
            return receipt_view(action, result)

    async def respond(message):
        call = message.pop("id", None)
        try:
            send({"id": call, "result": await handle(message)})
        except ValueError as error:
            send({"id": call, "error": str(error).splitlines()[0][:160]})
        except Exception:
            send({"id": call, "error": "body_request_failed",
                  "requestId": message.get("request_id")})

    async def on_attached():
        if owns_social_body() and not actions_in_flight and not skills.busy:
            await refresh_travel(attached=True)
            try:
                await reconcile_finished_meal(skills, lambda: owns_social_body() and not actions_in_flight)
            except Exception:
                print("Meal verification is still pending. Do not replay.", file=sys.stderr)
            try:
                await skills.reconcile_last_walk()
            except Exception:
                # The unchanged pending journal still blocks idle recovery.
                print("Last walk could not be reconciled. Check the original receipt.", file=sys.stderr)

            # A merchant can take longer than the transport timeout. Recover
            # only original results before publishing ready, never a new action.
            for rid in attempts.pending_trades():
                if not owns_social_body() or actions_in_flight or skills.busy:
                    break
                try:
                    async with asyncio.timeout(4):
                        await handle({"op": "result", "request_id": rid})
                except Exception:
                    print("Trade receipt still pending. Only query the original ID.", file=sys.stderr)

    try:
        # This acknowledgement describes the subprocess. Only the separate
        # native control event advertises the body as online.
        send({"ready": True})
        event_task = asyncio.create_task(forward())
        control_task = asyncio.create_task(control.run(on_attached=on_attached))
        if social is not None:
            social_task = asyncio.create_task(forward_social())
        while True:
            line = await asyncio.to_thread(sys.stdin.readline, 65537)
            if not line:
                break
            if len(line) > 65536 or not line.endswith("\n"):
                raise ValueError("request_frame_too_large")
            message = json.loads(line)
            if not isinstance(message, dict):
                raise ValueError("request_frame_must_be_an_object")
            if message.get("op") == "shutdown":
                break
            task = asyncio.create_task(respond(message))
            tasks.add(task)
            task.add_done_callback(tasks.discard)
    finally:
        body.after_poll = None
        await skills.stop()
        unsubscribe()
        if tasks:
            _, pending = await asyncio.wait(list(tasks), timeout=4)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
        running = [task for task in (event_task, control_task, social_task) if task is not None]
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)
        if control.attached:
            await body.destroy()
        elif not body.port.closing:
            await body.port.close()
        journal.close()


if __name__ == "__main__":
    try:
        asyncio.run(serve(sys.argv[1]))
    except Exception as error:
        send({"ready": False, "reason": type(error).__name__})
        sys.exit(1)
