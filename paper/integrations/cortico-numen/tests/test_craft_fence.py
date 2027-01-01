"""No item-state inference from a stopped actuator or a server budget error."""
import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from test_fenced_walk import Session, BODY, OWNER
import hosted
from craft_fence import craft_conflict, stopped_recipe
from gameplay import _craft_code
from minecraft_skills import SEQUENCE, compile_step

PARENT = "craft_parent_001"
RID = "csk_" + hashlib.sha256(f"{PARENT}:1".encode()).hexdigest()[:36]
STEP = dict(skill="craft", item="minecraft:crafting_table", count=1, useNearbyTable=False)


class VerticalLanding(IsolatedAsyncioTestCase):
    def test_bottom_of_shaft_is_not_the_unverified_upper_landing(self):
        world = "minecraft:overworld"
        step = dict(skill="goto", walkOnly=True, at=[-450, -17, -409])
        target = dict(x=-450, z=-409, dimension=world, column=True)
        scene = dict(dimension=world, block=[-450, -17, -410])
        denied = {PARENT: [-450, 67, -410]}
        def check(w=step, s=scene, blocked=denied):
            return hosted.landing_conflict(target, blocked, waypoint=w, scene=s)
        self.assertIsNone(check())
        self.assertEqual(check(None), PARENT)
        self.assertEqual(check(s=None), PARENT)
        self.assertEqual(check(dict(step, radius=1)), PARENT)
        self.assertEqual(check(dict(step, dimension="minecraft:the_end")), PARENT)
        self.assertEqual(check(s=dict(scene, dimension="minecraft:the_end")), PARENT)
        self.assertEqual(check(s=dict(scene, block=[-445, -17, -409])), PARENT)
        self.assertEqual(check(dict(step, at=[-450, 67, -409])), PARENT)
        self.assertEqual(check(dict(step, at=[-450, 63, -409]), dict(scene, block=[-450, 62, -410])), PARENT)
        self.assertEqual(check(blocked={**denied, "other": [-450, -13, -410]}), "other")

    def test_position_requires_current_live_world_and_sample(self):
        from datetime import datetime, timedelta, timezone
        from types import SimpleNamespace
        now = datetime.now(timezone.utc)
        world = "minecraft:overworld"
        body = SimpleNamespace(observation_scope=lambda snapshot: dict(worldKey=world))
        pose = SimpleNamespace(sampled_at=now, life_state="alive", dimension=world,
                               position=dict(x=-449.5, y=-17, z=-409.5))
        self.assertEqual(hosted.fresh_scene(body, pose, world, now)["block"], [-450, -17, -410])
        self.assertIsNone(hosted.fresh_scene(body, pose, "minecraft:the_end", now))
        self.assertIsNone(hosted.fresh_scene(body, pose, world, now - timedelta(seconds=4)))
        self.assertIsNone(hosted.fresh_scene(body, pose, world, now + timedelta(seconds=1)))
        pose.life_state = "dead"
        self.assertIsNone(hosted.fresh_scene(body, pose, world, now))


class CraftFence(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.file = Path(temp.name) / "role.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=temp.name)))
        await self.attach()
        parent = hosted.BodyAction(verb="native", request_id=PARENT, name=SEQUENCE, args=dict(steps=[STEP]))
        child = compile_step(STEP, RID)
        for action in (parent, child):
            self.journal.begin(BODY, action)
        code = _craft_code(STEP["item"], 1, close_after=True)
        fingerprint = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        self.port.ledger.begin(RID, fingerprint, self.port.task_connection)
        self.journal.settle(BODY, self.body.receipt(RID, "native", "unknown",
            data=dict(reason="native_rpc_unconfirmed", errorType="RuntimeError")))
        self.journal.settle(BODY, self.body.receipt(PARENT, SEQUENCE, "unknown", data=dict(steps_completed=0,
            outcomes=[dict(skill="craft", request_id=RID, status="unknown")], reason="step_not_verified")))
        self.assertFalse(stopped_recipe(self.port, PARENT))
        self.journal.begin(BODY, hosted.BodyAction(verb="stop", request_id="stop_recipe"))
        result = await self.port.halt("stop_recipe")
        self.assertEqual(result.status, "completed")
        self.journal.settle(BODY, self.body.receipt("stop_recipe", "stop", result.status, data=result.data))
        self.assertFalse(stopped_recipe(self.port, PARENT))
        await self.port.close()
        self.journal.close()
        await self.attach()

    async def attach(self):
        self.cfg, self.journal, self.body = hosted.load_body(self.file)
        self.addCleanup(self.journal.close)
        self.session = Session()
        self.port = self.body.port
        self.port.session = self.session
        await self.port.open()
        self.addAsyncCleanup(self.close_port, self.port)

    async def close_port(self, port):
        if not port.closing:
            await port.close()

    async def background(self, verb, name, suffix, task):
        rid = "background_" + suffix
        act = hosted.BodyAction(request_id=rid, verb=verb, name=name, args={})
        from agent_mc_harness.body.numen import PortResult
        pending = PortResult("accepted", "waiting", dict(id=rid, state="blocked"), task)
        with patch.object(self.body, "_connected", return_value=True), patch.object(self.port, "call", return_value=pending):
            rec = await self.body.act(act)
        self.assertEqual(rec.status, "accepted")
        self.journal.begin(BODY, act)
        self.journal.settle(BODY, rec)
        self.port.ledger.begin(rid, "a"*64, self.port.task_connection)
        self.port.ledger.save(rid, "accepted", "waiting", task)
        self.body.watch_native(act, rec)
        return rid

    async def test_event_poll_persists_only_observed_terminal_effects(self):
        rid = await self.background("native", "nourish", "meal", "t32")
        second = await self.background("attack", None, "fight", "t31")
        self.body.after_poll = lambda: hosted.settle_native_head(self.body, self.journal, BODY)
        with patch.object(hosted.SkillsBody, "poll_once", return_value=1):
            before = list(self.session.ops)
            self.assertEqual(await self.body.poll_once(), 1)
            self.assertEqual(self.journal.receipt(BODY, rid).status, "accepted")
            self.port.ledger.save(rid, "failed", "interrupted", "t32")
            self.port.ledger.save(second, "completed", "QD_NUMEN_ATTACK no_target", "t31")
            await self.body.poll_once()
            for key in (rid, second):
                result = self.journal.receipt(BODY, key)
                self.assertEqual(result.status, "failed")
                self.assertTrue(result.terminal)
            self.assertFalse(self.journal.receipt(BODY, second).data["effectsApplied"])
            changes = self.journal.db.total_changes
            await self.body.poll_once()
            self.assertEqual(self.journal.db.total_changes, changes)
            self.assertEqual(before, self.session.ops)

    async def test_ambiguous_meal_and_mismatched_task_remain_unconfirmed(self):
        rid = await self.background("native", "nourish", "ambiguous", "t55")
        fight = await self.background("attack", None, "mismatch", "t56")
        self.port.ledger.save(rid, "completed", "no deltas", "t55")
        self.port.ledger.save(fight, "failed", "mismatched task", "t57")
        before = list(self.session.ops)
        await hosted.settle_native_head(self.body, self.journal, BODY)
        for key in (rid, fight):
            self.assertFalse(self.journal.receipt(BODY, key).terminal)
        self.assertNotIn(rid, self.body.pending_native)
        self.assertEqual(before, self.session.ops)

    async def test_changed_owner_connection_or_fingerprint_does_not_release_body(self):
        rid = await self.background("attack", None, "locked", "t60")
        self.port.ledger.save(rid, "completed", "done", "t60")
        await hosted.settle_native_head(self.body, self.journal, "other")
        self.assertFalse(self.journal.receipt(BODY, rid).terminal)
        for column in ("epoch", "fingerprint"):
            db = self.port.ledger.db
            db.execute("SAVEPOINT drift")
            db.execute(f"UPDATE calls SET {column}='other' WHERE id=?", (rid,))
            await hosted.settle_native_head(self.body, self.journal, BODY)
            self.assertFalse(self.journal.receipt(BODY, rid).terminal)
            db.execute("ROLLBACK TO drift")
            db.execute("RELEASE drift")
        await hosted.settle_native_head(self.body, self.journal, BODY)
        self.assertEqual(self.journal.receipt(BODY, rid).status, "completed")

    async def test_stopped_walk_requires_exact_native_completion_and_protects_old_target(self):
        from minecraft_skills import bounded_goto_code
        # Replace only the isolated craft fixture with a completed walk followed
        # by a confirmed pause. Its higher-level goal was never witnessed.
        step = dict(skill="goto", at=[10, 72, 30], dimension="minecraft:overworld", walkOnly=True)
        child = compile_step(step, RID)
        upper = self.journal.db
        lower = self.port.ledger.db
        boot = lower.execute("SELECT epoch FROM calls WHERE id=?", (RID,)).fetchone()[0]
        code = bounded_goto_code(child.args, legacy=True)
        fmt = hashlib.sha256(json.dumps(["lua", {"code": code}], sort_keys=True).encode()).hexdigest()
        lower.execute("UPDATE calls SET fingerprint=?, status='completed' WHERE id=?", (fmt, RID))
        entry = dict(skill="goto", request_id=RID, status="unknown", dimension=step["dimension"],
                     worldKey=step["dimension"], generation="original", target=child.args,
                     origin_scene=dict(dimension=step["dimension"], block=[0,80,3]))
        parent = hosted.BodyAction(verb="native", request_id=PARENT, name=SEQUENCE, args=dict(steps=[step]))
        receipts = [self.body.receipt(PARENT, SEQUENCE, "unknown", data=dict(steps_completed=0,
                   outcomes=[entry], reason="arrival_position_unverified")),
                    self.body.receipt(RID, "move", "completed", data=dict(connection=boot, fingerprint=fmt))]
        for act, result in zip((parent, child), receipts):
            upper.execute("UPDATE dispatch SET action=?,receipt=? WHERE id=?",
                          (act.model_dump_json(), result.model_dump_json(), act.request_id))
        upper.commit()
        lower.commit()
        changes = (upper.total_changes, lower.total_changes)
        self.assertEqual(hosted.stopped_waypoint(self.port, PARENT), step["at"])
        blocked = {PARENT: step["at"]}
        self.assertEqual(hosted.landing_conflict(dict(x=14, z=30), blocked), PARENT)
        self.assertIsNone(hosted.landing_conflict(dict(x=15,z=30), blocked))
        self.assertEqual(changes, (upper.total_changes, lower.total_changes))
        for database, sql in ((lower, "UPDATE calls SET task='t2' WHERE status='completed'"),
                              (lower, "UPDATE hosted_stops SET pause_confirmed=0"),
                              (lower, "UPDATE calls SET fingerprint='changed'"),
                              (upper, "UPDATE dispatch SET receipt=null WHERE id='stop_recipe'")):
            database.execute("SAVEPOINT negative")
            database.execute(sql)
            self.assertIsNone(hosted.stopped_waypoint(self.port, PARENT))
            database.execute("ROLLBACK TO negative")
            database.execute("RELEASE negative")
        self.assertEqual(hosted.stopped_waypoint(self.port, PARENT), step["at"])

    async def test_requires_both_ledgers_exact_launch_and_current_lease(self):
        self.assertTrue(stopped_recipe(self.port, PARENT))
        self.assertFalse(stopped_recipe(self.port, PARENT + "x"))
        self.port.stopping.set()
        self.assertFalse(stopped_recipe(self.port, PARENT))
        self.port.stopping.clear()
        db = self.port.ledger.db
        for sql in ("UPDATE hosted_stops SET pause_confirmed=0",
                    "UPDATE calls SET task='t1' WHERE status='unknown'",
                    "UPDATE calls SET fingerprint='different' WHERE status='unknown'",
                    "UPDATE calls SET status='accepted' WHERE status='unknown'",
                    "UPDATE calls SET epoch='elsewhere' WHERE status='unknown'"):
            db.execute("SAVEPOINT tamper")
            db.execute(sql)
            self.assertFalse(stopped_recipe(self.port, PARENT), sql)
            db.execute("ROLLBACK TO tamper")
            db.execute("RELEASE tamper")
        self.assertTrue(stopped_recipe(self.port, PARENT))

    async def test_new_sequence_direct_manual_grid_and_composite_replay_blocked(self):
        for attempt in (dict(steps=[dict(STEP, count=2)]), dict(verb="craft"), dict(verb="craft_torches"),
                        dict(steps=[{"skill": "survey"}, {"skill": "craft", "grid": []}])):
            result = craft_conflict(self.journal, BODY, "new_craft_01", **attempt)
            self.assertEqual(result["original_request_id"], RID)
            self.assertTrue(result["dispatch_skipped"])
            self.assertFalse(result["retry_allowed"])
        self.assertIsNone(craft_conflict(self.journal, OWNER, "other_body", verb="craft"))
        self.assertIsNone(craft_conflict(self.journal, BODY, "survey_001", steps=[{"skill": "survey"}]))

    async def test_other_recipe_is_pinned_without_resolving_the_original(self):
        from craft_fence import independent_recipe
        original = self.journal.receipt(BODY, RID)
        for item in ("stone_sword", "stick"):
            step = dict(STEP, item="minecraft:" + item, useNearbyTable=True)
            pin = independent_recipe(self.port, [step])
            self.assertEqual(pin[2:6], (PARENT, RID, STEP["item"], step["item"]))
            self.assertNotEqual(pin, independent_recipe(self.port, [dict(step, count=3)]))
            for invalid in ([dict(STEP, count=3)], [dict(step, item="mod:stick")],
                            [dict(step, item="minecraft:stick_from_bamboo")], [dict(step, count=-1)],
                            [dict(step, grid=[])], [step, step], [dict(step, skill="eat")], None):
                self.assertIsNone(independent_recipe(self.port, invalid))
        self.assertEqual(self.journal.receipt(BODY, RID), original)
        self.port.ledger.db.execute("UPDATE hosted_stops SET pause_confirmed=0")
        self.assertIsNone(independent_recipe(self.port, [step]))

    async def test_hold_reports_exact_previous_recipe_without_reissuing_it(self):
        direct = craft_conflict(self.journal, BODY, "craft_held_01", verb="craft")
        self.assertEqual(direct["heldRecipeId"], STEP["item"])
        self.assertFalse(direct["retry_allowed"])
        self.assertIn("numen_do", direct["nextCheck"])
        held = craft_conflict(self.journal, BODY, "craft_held_02", steps=[STEP])
        self.assertEqual(held["heldRecipeId"], STEP["item"])
        self.assertNotIn("numen_do", held["nextCheck"])
        self.assertNotIn("next_safe_read", held)
        self.assertEqual(self.journal.receipt(BODY, RID).status, "unknown")

    async def test_basic_material_chains_use_exact_canonical_ids_only(self):
        from craft_fence import independent_recipe
        for item in ("oak_planks", "cherry_planks", "bamboo_planks", "birch_door", "white_bed"):
            step = dict(STEP, item="minecraft:" + item, count=4)
            self.assertEqual(independent_recipe(self.port, [step])[5], step["item"])
        for item in ("minecraft:oak_planks_from_logs", "minecraft:driftwood_planks",
                     "minecraft:oak_planks/other", "mod:oak_planks", "minecraft:crafting_table"):
            self.assertIsNone(independent_recipe(self.port, [dict(STEP, item=item)]))
        self.assertIsNone(independent_recipe(self.port, [dict(STEP, item="minecraft:oak_planks"), STEP]))
        self.assertEqual(self.journal.receipt(BODY, RID).status, "unknown")

    async def check_new_goal(self, busy=False, switched=False, retry=False):
        self.session.extra_facts["workPending"] = busy
        frames, handled = [], []
        class Control:
            attached = False
            def __init__(self, *args): pass
            def state(self): return "ready"
            async def run(self, **kwargs): pass

        step = dict(STEP, item="minecraft:stone_sword", useNearbyTable=True)
        message = dict(id="probe", op="skill_submit", request_id="new_recipe_01",
                       steps=[dict(STEP, count=4) if retry else step])
        async def fake_submit(request, steps, *, can_submit):
            if switched:
                self.port.stopping.set()
            if not can_submit():
                return {"status": "rejected", "reason": "body_busy"}
            handled.append(steps)
            return {"status": "accepted"}
        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", frames.append),
              patch.object(hosted.SkillSequence, "submit_with_read_back", side_effect=fake_submit),
              patch.object(hosted.sys, "stdin", io.StringIO(json.dumps(message) + "\n"))):
            await hosted.serve(self.file)
        result = next(row for row in frames if row.get("id") == "probe")["result"]
        if busy or retry:
            self.assertEqual(result["reason"], "craft_effect_unverified")
        elif switched:
            self.assertEqual(result["reason"], "body_busy")
        self.assertEqual(handled, [] if busy or retry or switched else [[step]])
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))
        journal = hosted.ActionJournal(self.file.parent / "cortico-actions.sqlite3")
        try:
            for rid in (PARENT, RID):
                self.assertEqual(journal.receipt(BODY, rid).status, "unknown")
        finally:
            journal.close()

    async def test_submit_new_recipe_only_after_idle(self):
        await self.check_new_goal()

    async def test_different_recipe_still_needs_native_idle(self):
        await self.check_new_goal(busy=True)

    async def test_lease_lost_after_check_skips_new_recipe(self):
        await self.check_new_goal(switched=True)

    async def test_same_recipe_with_different_count_stays_quarantined(self):
        await self.check_new_goal(retry=True)

    async def replay(self, busy):
        self.session.extra_facts["workPending"] = busy
        frames = []

        class Control:
            attached = False
            def __init__(self, *args): pass
            def state(self): return "ready"
            async def run(self, **kwargs): pass

        stream = io.StringIO(json.dumps({"id": "probe", "op": "recovery_check"}) + "\n")
        with (patch.object(hosted, "load_body", return_value=(self.cfg, self.journal, self.body)),
              patch.object(hosted, "Control", Control), patch.object(hosted, "send", frames.append),
              patch.object(hosted.sys, "stdin", stream)):
            await hosted.serve(self.file)
        self.assertEqual(next(row for row in frames if row.get("id") == "probe")["result"]["idle"], not busy)
        self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))
        journal = hosted.ActionJournal(self.file.parent / "cortico-actions.sqlite3")
        try:
            for rid in (PARENT, RID):
                original = journal.receipt(BODY, rid)
                self.assertEqual((original.status, original.terminal, original.retry_allowed), ("unknown", False, False))
        finally:
            journal.close()

    async def test_idle_without_dispatch_or_rewriting_receipts(self):
        await self.replay(False)

    async def test_busy_native_body_stays_blocked(self):
        await self.replay(True)
