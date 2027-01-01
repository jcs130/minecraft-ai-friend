"""A delayed walk is an occupied actuator until both ledgers agree and the current body is idle."""
from contextlib import nullcontext
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase

from test_fenced_walk import Session, BODY, OWNER
import hosted
from fenced_walk import UnresolvedColumns
from minecraft_skills import SEQUENCE, SkillSequence, bounded_goto_code, compile_step, lease_digest

PARENT = "late_sequence_01"
RID = "csk_" + hashlib.sha256(f"{PARENT}:1".encode()).hexdigest()[:36]
WORLD = "minecraft:overworld"
STEP = dict(skill="goto", walkOnly=True, dimension=WORLD, at=[20, 73, 55])


class LateLanding(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.file = Path(tmp.name) / "test.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=tmp.name)))
        await self.attach()
        self.stage_walk()

    def stage_walk(self, step=STEP):
        self.boot = self.port.task_connection
        self.child = compile_step(step, RID)
        for op in (hosted.BodyAction(verb="native", name=SEQUENCE, request_id=PARENT, args=dict(steps=[step])),
                   self.child):
            self.journal.begin(BODY, op)
        self.entry = dict(skill="goto", request_id=RID, status="accepted", dimension=WORLD, worldKey=WORLD,
                          generation=lease_digest(self.cfg, self.port.boot, self.port.epoch),
                          target=self.child.args, origin_scene=dict(dimension=WORLD, block=[9,75,43]))
        self.origin = self.body.receipt(PARENT, SEQUENCE, "unknown",
            data=dict(steps_completed=0, outcomes=[self.entry], reason="step_not_verified"))
        self.journal.settle(BODY, self.origin)
        wire = bounded_goto_code(self.child.args, legacy=True)
        sig = hashlib.sha256(json.dumps(["lua", {"code": wire}], sort_keys=True).encode()).hexdigest()
        self.port.ledger.begin(RID, sig, self.boot)
        self.port.ledger.save(RID, "completed", "finished near destination", "t72")
        raw = self.port.ledger.get(RID, self.boot)
        self.finished = self.body.receipt(RID, "move", "completed", raw["text"], data=raw["data"])
        self.journal.settle(BODY, self.finished)

    async def attach(self):
        self.cfg, self.journal, self.body = hosted.load_body(self.file)
        self.addCleanup(self.journal.close)
        self.port = self.body.port
        self.session = self.port.session = Session()
        await self.port.open()
        self.addAsyncCleanup(self.close_port, self.port)

    async def close_port(self, port):
        if not port.closing:
            await port.close()

    def verify(self):
        return hosted.stopped_waypoint(self.port, PARENT)

    async def test_two_ledgers_survive_restart_but_never_prove_arrival(self):
        for turn in range(2):
            if turn:
                await self.port.close()
                self.journal.close()
                await self.attach()
            self.assertEqual(self.verify(), STEP["at"])
            self.assertEqual(self.journal.receipt(BODY, PARENT), self.origin)
            columns = UnresolvedColumns(self.journal, BODY)
            self.session.extra_facts["workPending"] = True
            self.assertIsNone(await columns.idle(self.port))
            self.session.extra_facts["workPending"] = False
            self.assertTrue(await columns.idle(self.port))
            self.session.after_read = lambda: setattr(self.port, "owned_epoch", self.port.epoch + 1)
            self.assertIsNone(await columns.idle(self.port))
            self.assertIsNone(self.verify())
            self.port.owned_epoch = self.port.epoch
            self.assertNotIn(("call", RID), self.session.ops)
            self.assertNotIn(("result", RID), self.session.ops)

    async def test_invalid_native_fingerprint_task_window_and_body_fail_closed(self):
        for field, bad in (("body", OWNER), ("status", "accepted"), ("status", "unknown"),
                           ("epoch", "other"), ("task", "not-a-task"), ("fingerprint", "other"),
                           ("text", "other message")):
            with self.subTest(field=field, bad=bad):
                self.port.ledger.db.execute(f"UPDATE calls SET {field}=? WHERE id=?", (bad, RID))
                self.assertIsNone(self.verify())
                self.port.ledger.db.rollback()
        self.port.ledger.begin("sibling_request", "unknown", self.boot)
        self.port.ledger.save("sibling_request", "completed", "", "t72")
        self.assertIsNone(self.verify())

    async def test_ambiguous_witnesses_and_mixed_or_relative_moves_remain_unresolved(self):
        db = self.journal.db
        for changes in (dict(status="unknown"), dict(request_id="other_id"), dict(generation="other"),
                        dict(worldKey="minecraft:aincrad"), dict(target={}), dict(arrival={}),
                        dict(origin_scene=dict(dimension="minecraft:aincrad",block=[9,75,43]))):
            with self.subTest(keys=list(changes)):
                data = self.origin.model_dump(mode="json")
                data["data"]["outcomes"][0].update(changes)
                db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (json.dumps(data), PARENT))
                self.assertIsNone(self.verify())
                db.rollback()
        for steps in ([dict(STEP, at=["~11",73,55])], [dict(STEP, walkOnly=False)], [STEP, STEP]):
            act = self.journal.action(BODY, PARENT).model_dump(mode="json")
            act["args"]["steps"] = steps
            db.execute("UPDATE dispatch SET action=? WHERE id=?", (json.dumps(act), PARENT))
            self.assertIsNone(self.verify())
            db.rollback()
        self.assertEqual(self.verify(), STEP["at"])

    def mark_interrupted(self):
        data = self.origin.model_dump(mode="json")
        data["data"]["reason"] = "sequence_interrupted_check_original_step_ids"
        self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (json.dumps(data), PARENT))
        actual = self.finished.model_dump(mode="json")
        actual["execution_id"] = "t72"
        self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (json.dumps(actual), RID))
        self.journal.db.commit()

    async def stop(self, name):
        self.journal.begin(BODY, hosted.BodyAction(verb="stop", request_id=name))
        result = await self.port.halt(name)
        self.assertEqual(result.status,"completed")
        self.journal.settle(BODY, self.body.receipt(name,"stop",result.status,data=result.data))

    def lost_rpc(self):
        """Admission was journalled but no task number or native reply ever arrived."""
        text = "Original hosted action outcome unknown; query its request ID."
        unknown = self.body.receipt(RID, "move", "unknown", text,
            data={"reason": "native_rpc_unconfirmed", "errorType": "RuntimeError"})
        parent = self.origin.model_dump(mode="json")
        parent["data"]["outcomes"][0].update(status="unknown", text=text, instanceId=None, worldUuid=None)
        with self.journal.db:
            self.journal.db.executemany("UPDATE dispatch SET receipt=? WHERE id=?",
                                        [(json.dumps(parent), PARENT), (unknown.model_dump_json(), RID)])
        with self.port.ledger.db as db:
            db.execute("UPDATE calls SET task=NULL, status='unknown', text=? WHERE id=?",
                       ("Dispatch recorded; outcome not yet received.", RID))

    async def test_lost_rpc_then_halt_unlocks_unrelated_work_only_on_fresh_idle(self):
        self.lost_rpc()
        originals = tuple(self.journal.receipt(BODY, k) for k in (PARENT, RID))
        self.assertIsNone(self.verify())
        await self.stop("matched_stop")
        # halt itself reconciles the original RPC once before rotating the lease.
        self.assertEqual([item for item in self.session.ops if item[0] in ("call", "result")],
                         [("result", RID)])
        self.session.ops.clear()
        for restart in (False, True):
            if restart:
                await self.port.close()
                self.journal.close()
                await self.attach()
            self.assertEqual(self.verify(), STEP["at"])
            self.assertIsNone(hosted.ended_pure_walk(self.port, PARENT))
            held = {PARENT: self.verify()}
            self.assertEqual(hosted.landing_conflict(dict(x=24,z=55), held), PARENT)
            self.assertIsNone(hosted.landing_conflict(dict(x=25,z=55), held))
            columns = UnresolvedColumns(self.journal, BODY)
            self.session.extra_facts["workPending"] = True
            self.assertIsNone(await columns.idle(self.port))
            self.session.extra_facts["workPending"] = False
            self.assertTrue(await columns.idle(self.port))
            self.assertEqual(tuple(self.journal.receipt(BODY, k) for k in (PARENT, RID)), originals)
            self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))

    async def test_lost_rpc_in_rotated_window_requires_both_adjacent_confirmed_halts(self):
        # Recreate a later window with the same boot and a new task connection.
        with self.journal.db as db:
            db.execute("DELETE FROM dispatch")
        with self.port.ledger.db as db:
            db.execute("DELETE FROM calls")
        await self.stop("previous_stop")
        self.stage_walk()
        self.lost_rpc()
        await self.stop("next_stop")
        self.assertEqual(self.verify(), STEP["at"])
        with self.port.ledger.db as db:
            db.execute("UPDATE hosted_stops SET pause_confirmed=0 WHERE id='previous_stop'")
        self.assertIsNone(self.verify())

    async def test_lost_rpc_must_match_every_identity_and_never_mask_another_effect(self):
        self.lost_rpc()
        await self.stop("matched_stop")
        self.assertEqual(self.verify(), STEP["at"])
        up, native = self.journal.db, self.port.ledger.db
        for db, sql in (
            (native, "UPDATE calls SET task='t7' WHERE status='unknown'"),
            (native, "UPDATE calls SET text='other unknown' WHERE status='unknown'"),
            (native, "UPDATE calls SET fingerprint='wrong' WHERE status='unknown'"),
            (native, "UPDATE hosted_stops SET pause_confirmed=0"),
            (native, "UPDATE hosted_stops SET pause_epoch=5"),
            (up, "UPDATE dispatch SET action=json_set(action,'$.args.steps[0].walkOnly',0) WHERE id='late_sequence_01'"),
            (up, "UPDATE dispatch SET action=json_set(action,'$.args.steps[1]',json('{}')) WHERE id='late_sequence_01'"),
            (up, "UPDATE dispatch SET action=json_set(action,'$.args.x',30) WHERE id LIKE 'csk_%'"),
            (up, "UPDATE dispatch SET receipt=json_set(receipt,'$.data.outcomes[0].generation','wrong') WHERE id='late_sequence_01'"),
            (up, "UPDATE dispatch SET receipt=json_set(receipt,'$.data.outcomes[0].instanceId','other') WHERE id='late_sequence_01'"),
            (up, "UPDATE dispatch SET receipt=json_set(receipt,'$.data.outcomes[0].worldKey','other') WHERE id='late_sequence_01'"),
            (up, "UPDATE dispatch SET receipt=json_set(receipt,'$.data.reason','other') WHERE id LIKE 'csk_%'"),
            (up, "DELETE FROM dispatch WHERE id='matched_stop'"),
        ):
            with self.subTest(sql=sql):
                db.execute(sql)
                self.assertIsNone(self.verify())
                db.rollback()

    async def test_lost_rpc_unrelated_later_stop_is_insufficient(self):
        self.lost_rpc()
        self.journal.begin(BODY, hosted.BodyAction(verb="inventory", request_id="different_read"))
        await self.stop("later_stop")
        self.assertIsNone(self.verify())

    async def test_interrupted_accepted_walk_needs_immediate_matching_halt_in_both_journals(self):
        self.mark_interrupted()
        before = self.journal.receipt(BODY, PARENT)
        self.assertIsNone(self.verify())
        await self.stop("first_halt")
        self.assertEqual(self.verify(), STEP["at"])
        await self.stop("another_halt")
        self.assertEqual(self.verify(), STEP["at"])
        self.assertEqual(self.journal.receipt(BODY,PARENT), before)
        self.assertEqual(before.status, "unknown")
        for db, sql in (
            (self.port.ledger.db,"UPDATE hosted_stops SET pause_confirmed=0 WHERE id='first_halt'"),
            (self.port.ledger.db,"UPDATE hosted_stops SET pause_epoch=5 WHERE id='first_halt'"),
            (self.port.ledger.db,"DELETE FROM calls WHERE id='first_halt'"),
            (self.journal.db,"DELETE FROM dispatch WHERE id='first_halt'"),
            (self.journal.db,"UPDATE dispatch SET receipt=json_set(receipt,'$.terminal',0) WHERE id='first_halt'"),
            (self.journal.db,"UPDATE dispatch SET receipt=json_set(receipt,'$.data.outcomes[0].generation','wrong') WHERE id='late_sequence_01'"),
            (self.journal.db,"UPDATE dispatch SET receipt=json_set(receipt,'$.data.outcomes[0].status','unknown') WHERE id='late_sequence_01'")):
            with self.subTest(sql=sql):
                db.execute(sql)
                self.assertIsNone(self.verify())
                db.rollback()
        await self.port.close()
        self.journal.close()
        await self.attach()
        self.assertEqual(self.verify(), STEP["at"])
        self.assertEqual(self.journal.receipt(BODY,PARENT), before)
        self.assertFalse(any(op in ("call","result") for op, _ in self.session.ops))

    async def test_unrelated_later_halt_never_proves_interrupted_walk(self):
        self.mark_interrupted()
        self.port.ledger.begin("another_action", "unknown", self.boot)
        self.port.ledger.save("another_action", "completed", "finished", "t73")
        await self.stop("not_immediate")
        self.assertIsNone(self.verify())

    async def test_late_child_completes_from_native_cache_without_rpc_or_parent_settlement(self):
        accepted = self.body.receipt(RID, "move", "accepted",
            data=dict(reason="walk_in_progress", originalRequestId=RID, targetReached=False))
        self.journal.db.execute("UPDATE dispatch SET receipt=? WHERE id=?", (accepted.model_dump_json(), RID))
        self.journal.db.commit()
        self.assertIsNone(self.verify())
        control = SimpleNamespace(state=lambda:"ready")
        skills = SkillSequence(self.body, self.journal, BODY, control, nullcontext, lambda x:None)
        before = self.session.ops[:]
        await skills.reconcile_last_walk()
        self.assertEqual(self.session.ops, before)
        self.assertEqual(self.journal.receipt(BODY, RID).status, "completed")
        self.assertEqual(self.journal.receipt(BODY, PARENT), self.origin)
        self.assertEqual(self.verify(), STEP["at"])

    def clean_walk(self, text=None):
        self.mark_interrupted()
        text = text if text is not None else (
            "ok · 2 calls · 10 s\nstderr:\nline 1 numen_hosted.move.walk_only: reached 20,73,55.\n"
            "returned: {distance_left = 0.2, dug = 0, dug_at = {}, flown = 0, flying = false, "
            "glided = {}, landed_at = {}, opened_at = {}, placed = 0, placed_at = {}, "
            "pos = {x = 20.34, y = 73, z = 55.42}, rulings = {}, took_off_at = {}}")
        self.port.ledger.db.execute("UPDATE calls SET text=? WHERE id=?", (text, RID))
        self.port.ledger.db.commit()
        self.journal.db.execute("UPDATE dispatch SET receipt=json_set(receipt,'$.text',?) WHERE id=?", (text, RID))
        self.journal.db.commit()
        self.session.extra_facts["dimension"] = WORLD
        self.session.battlefield = dict(dimension=WORLD)
        return text

    async def retire(self, owns=lambda: True):
        return await hosted.reconcile_ended_walk(self.port, [PARENT], owns)

    async def radius_walk(self):
        with self.journal.db as db:
            db.execute("DELETE FROM dispatch")
        with self.port.ledger.db as db:
            db.execute("DELETE FROM calls")
        await self.stop("previous_stop")
        self.stage_walk(dict(STEP, radius=2))
        text = self.clean_walk(
            "ok · 2 calls · 3 s\nstderr:\nline 1 numen_hosted.move.walk_only: "
            "arrived within 2 blocks of 20,73,55, standing at 18,73,56.\n"
            "returned: {distance_left = 0, dug = 0, dug_at = {}, flown = 0, flying = false, "
            "glided = {}, landed_at = {}, opened_at = {}, placed = 0, placed_at = {}, "
            "pos = {x = 18.48, y = 73, z = 55.57}, rulings = {}, took_off_at = {}}")
        with self.port.ledger.db as db:
            db.execute("UPDATE calls SET task=NULL WHERE id=?", (RID,))
        with self.journal.db as db:
            db.execute("UPDATE dispatch SET receipt=json_set(receipt,'$.execution_id',null) WHERE id=?", (RID,))
        self.assertIsNone(self.verify())
        await self.stop("matched_stop")
        self.assertEqual(self.verify(), [*STEP["at"], 2])
        return text

    async def test_interrupted_radius_releases_occupancy_but_not_goal_across_restart(self):
        await self.radius_walk()
        originals = tuple(self.journal.receipt(BODY, k) for k in (PARENT, RID))
        for restart in (False, True):
            if restart:
                await self.port.close()
                self.journal.close()
                await self.attach()
            self.assertEqual(self.verify(), [*STEP["at"], 2])
            self.assertFalse(await self.retire())
            self.assertEqual(tuple(self.journal.receipt(BODY, k) for k in (PARENT, RID)), originals)
            columns = UnresolvedColumns(self.journal, BODY)
            self.session.extra_facts["workPending"] = True
            self.assertIsNone(await columns.idle(self.port))
            self.session.extra_facts["workPending"] = False
            self.assertTrue(await columns.idle(self.port))
            self.assertFalse(any(op in ("call", "result") for op, _ in self.session.ops))

    async def test_both_radii_and_column_spread_preserve_edges_and_floors(self):
        await self.radius_walk()
        held = {PARENT:self.verify()}
        for radius in range(5):
            edge = 20 + 4 + 2 + radius
            for x in (edge-1, edge, edge+1):
                step = dict(STEP, at=[x, 125, 55])
                if radius:
                    step.update(radius=radius)
                self.assertEqual(hosted.landing_conflict(dict(x=x,z=55,column=True), held, waypoint=step,
                    scene=dict(block=[x-1,125,55],dimension=WORLD)), PARENT if x<=edge else None)
        self.assertEqual(hosted.landing_conflict(dict(x=28,z=55,column=True), held), PARENT)
        self.assertIsNone(hosted.landing_conflict(dict(x=29,z=55,column=True), held))

    async def test_radius_requires_original_pure_walk_both_ledgers_and_bound_stop(self):
        text = await self.radius_walk()
        up, native = self.journal.db, self.port.ledger.db
        for bad in (text.replace("dug = 0","dug = 1"), text.replace("placed = 0","placed = 1"),
                    text.replace("opened_at = {}","opened_at = {1}"), text.replace("within 2","within 3"),
                    text.replace("20,73,55","20,73,56"), text.replace("18.48","16.48"),
                    text.replace("18,73,56","18,73,55"), text+"trailing"):
            native.execute("UPDATE calls SET text=? WHERE id=?", (bad,RID))
            up.execute("UPDATE dispatch SET receipt=json_set(receipt,'$.text',?) WHERE id=?", (bad,RID))
            self.assertIsNone(self.verify())
            native.rollback()
            up.rollback()
        for db,sql in (
            (native, "UPDATE calls SET fingerprint='bad' WHERE status='completed'"),
            (native, "UPDATE hosted_stops SET pause_confirmed=0 WHERE id='previous_stop'"),
            (up, "UPDATE dispatch SET receipt=json_set(receipt,'$.data.outcomes[0].instanceId','other') WHERE id='late_sequence_01'"),
            (up, "UPDATE dispatch SET receipt=json_set(receipt,'$.data.reason','step_not_verified') WHERE id='late_sequence_01'")):
            db.execute(sql)
            self.assertIsNone(self.verify())
            db.rollback()
        self.assertIsNone(hosted.stopped_waypoint(SimpleNamespace(), PARENT))
        self.assertEqual(self.verify(), [*STEP["at"], 2])

    async def test_recover_walk_finishes_only_interrupted_verification(self):
        self.clean_walk()
        self.assertFalse(await self.retire())
        await self.stop("first_halt")
        prior = self.journal.receipt(BODY, PARENT)
        child = self.journal.receipt(BODY, RID)
        self.session.ops.clear()
        self.assertEqual(await self.retire(), (PARENT,))
        actual = self.journal.receipt(BODY, PARENT)
        self.assertEqual((actual.terminal,actual.retry_allowed,actual.status),(True,False,"failed"))
        self.assertEqual(actual.data["originalReceipt"], prior.model_dump(mode="json"))
        self.assertEqual(actual.data["reason"],"walk_finished_arrival_unverified")
        self.assertFalse(actual.data["outcomes"][0]["arrivalVerified"])
        self.assertEqual(actual.data["steps_completed"], 0)
        self.assertEqual(child, self.journal.receipt(BODY,RID))
        self.assertFalse(await self.retire())
        self.assertEqual(self.session.ops,[("facts",None),("battlefield",None)])
        self.assertIsNone(self.verify())

    async def test_never_retire_on_wrong_world_work_or_owner(self):
        self.clean_walk()
        await self.stop("first_halt")
        self.assertFalse(await self.retire(lambda: False))
        self.session.extra_facts["workPending"]=True
        self.assertFalse(await self.retire())
        self.session.extra_facts["workPending"]=False
        self.session.extra_facts["dimension"]="minecraft:aincrad"
        self.session.battlefield=dict(dimension="minecraft:aincrad")
        self.assertFalse(await self.retire())
        self.assertEqual(self.journal.receipt(BODY,PARENT).status,"unknown")

    async def test_lease_change_after_end_sample_blocks_recovery(self):
        self.clean_walk()
        await self.stop("first_halt")
        self.session.after_read=lambda:setattr(self.port,"owned_epoch",self.port.epoch+1)
        self.assertFalse(await self.retire())
        self.port.owned_epoch=self.port.epoch
        self.assertEqual(self.journal.receipt(BODY,PARENT).status,"unknown")

    async def test_motion_without_exact_zero_terrain_end_report_stays_unknown(self):
        original=self.clean_walk()
        await self.stop("first_halt")
        for a,b in (("dug = 0","dug = 1"), ("placed = 0","placed = 1"), ("opened_at = {}","opened_at = {1}"),
                    ("20.34","19.98"), ("y = 73","y = 72"), ("55.42","56.0"), ("0.2","3.8"),
                    ("20.34","1"*330), ("walk_only","walk"), ("walk_only","walk_only\nerror")):
            with self.subTest(replace=a):
                self.clean_walk(original.replace(a,b))
                self.assertFalse(await self.retire())
        self.assertEqual(self.journal.receipt(BODY,PARENT).status,"unknown")

    async def test_no_issuance_when_halt_or_child_evidence_changes(self):
        self.clean_walk()
        await self.stop("first_halt")
        def changed():
            self.port.ledger.db.execute("UPDATE hosted_stops SET pause_confirmed=0 WHERE id='first_halt'")
            self.port.ledger.db.commit()
        self.session.after_read=changed
        self.assertFalse(await self.retire())
        self.assertEqual(self.journal.receipt(BODY,PARENT).status,"unknown")

    async def test_normal_unverified_arrival_and_partial_steps_are_out_of_scope(self):
        self.clean_walk()
        await self.stop("first_halt")
        for path,value in (("reason","step_not_verified"),("reason","arrival_position_unverified"),
                           ("outcomes[0].worldKey","wrong"), ("outcomes[0].instanceId","unproved"),
                           ("steps_completed",1), ("outcomes[0].generation","wrong")):
            self.journal.db.execute("UPDATE dispatch SET receipt=json_set(receipt,?,?) WHERE id=?",
                                    ("$.data."+path,value,PARENT))
            self.journal.db.commit()
            self.assertFalse(await self.retire())
            self.clean_walk()

    async def test_recovery_replays_no_tail_and_reopens_with_frozen_receipts(self):
        self.clean_walk()
        await self.stop("first_halt")
        await self.port.close()
        self.journal.close()
        await self.attach()
        self.session.extra_facts["dimension"]=WORLD
        self.session.battlefield=dict(dimension=WORLD)
        self.session.ops.clear()
        self.assertEqual(await self.retire(),(PARENT,))
        saved=self.journal.receipt(BODY,PARENT)
        self.assertFalse(await self.retire())
        self.assertEqual(self.journal.receipt(BODY,PARENT),saved)
        self.assertFalse(any(op in ("call","result")for op,_ in self.session.ops))
