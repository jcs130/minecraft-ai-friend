import io
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
import hosted
from agent_mc_harness.models import ActionReceipt, BodyAction
from gameplay import command_display, gameplay_receipt
from goal_attempts import GoalAttempts
from team_travel import TEAM_GOAL, structured_command, team_travel

BODY = "10000000-0000-0000-0000-000000000012"
TARGET = "20000000-0000-0000-0000-000000000034"
OTHER = "30000000-0000-0000-0000-000000000056"
LINE = f"/mycli locate tp {TARGET} --json"
HERE = {"dimension": "minecraft:overworld", "x": -391.5, "y": 117.0, "z": -513.5}
ARRIVED = {"actorUuid": BODY, "action": "tp", "targetUuid": TARGET, "status": "arrived", "reason": "arrived",
           "arrivalConfirmed": True, "ok": True, "actualPosition": HERE, "targetPosition": {**HERE, "x": -389}}
COOLDOWN = {**ARRIVED, "ok": False, "arrivalConfirmed": False, "status": "refused", "reason": "cooldown",
            "retryAfterSeconds": 17}
OLD_OK = "已安全抵达 舟行 身边。 dimension=minecraft:overworld x=-392 y=117 z=-514"
OLD_WAIT = "传送冷却还剩 17 秒；等待结束再传一次，/mycli locate list 可先核对队友。"


def record(row):
    return "MC_LOCATE " + json.dumps(row)


def body_action(line=LINE, rid="test_team"):
    return BodyAction(verb="command", request_id=rid, args={"line": line})


def native(action, output, echo=None):
    line = echo or action.args["line"]
    text = ('ok\nreturned: {numen_command_receipt = {command = "' + line + '", result = 1}}\n'
            'stdout:\n' + output)
    return ActionReceipt(request_id=action.request_id, verb="command", status="completed", terminal=True,
                         text=text, data={"id": action.request_id, "state": "partial",
                                          "message": json.dumps({"success": True, "message": text})})


class TravelFactsTest(unittest.TestCase):
    def check(self, line, output, status, reason, *, echo=None):
        action = body_action(line)
        raw = native(action, output, echo)
        receipt = gameplay_receipt(action, raw, BODY)
        old = command_display(action, raw.model_dump(mode="json"), BODY)
        self.assertEqual(old, receipt.model_dump(mode="json"))
        self.assertEqual((receipt.status, receipt.data["reason"], receipt.terminal),
                         (status, reason, status != "unknown"))
        return receipt

    def test_distinguishes_delivery_arrival_and_shared_cooldown(self):
        ok = self.check(LINE, OLD_OK + "\n" + record(ARRIVED), "completed", "arrived")
        self.assertEqual(ok.data["receipt"]["actualPosition"], HERE)
        self.assertEqual(ok.retry_after_ms, 20000)
        denied = self.check(LINE, OLD_WAIT + "\n" + record(COOLDOWN), "rejected", "cooldown")
        self.assertEqual(denied.retry_after_ms, 17000)
        hidden = {**COOLDOWN, "reason": "unknown_or_hidden"}
        hidden.pop("retryAfterSeconds")
        self.assertIsNone(self.check(LINE, record(hidden), "rejected", "unknown_or_hidden").retry_after_ms)

    def test_unbound_or_inconsistent_proof_cannot_complete_or_use_legacy_text(self):
        wrong = [{**ARRIVED, **bad} for bad in (
            {"actorUuid": OTHER}, {"action": "list"}, {"targetUuid": OTHER}, {"arrivalConfirmed": False},
            {"targetPosition": None}, {"targetPosition": {**HERE, "x": -370}},
            {"targetPosition": {**HERE, "dimension": "minecraft:the_end"}},
            {"status": "unknown"}, {"ok": 1}, {"reason": "cooldown"},
        )]
        for line in [record(row) for row in wrong] + ["MC_LOCATE {", record(ARRIVED) + "\n" + record(COOLDOWN),
                                                      "stderr:\n" + record(ARRIVED), ""]:
            with self.subTest(line=line):
                result = self.check(LINE, OLD_OK + "\n" + line, "unknown", "locate_effect_unconfirmed")
                self.assertEqual(result.data["next_safe_args"]["requestId"], "test_team")
        self.check(LINE, record(ARRIVED), "unknown", "locate_effect_unconfirmed", echo=LINE.replace(TARGET, OTHER))
        self.check(LINE, OLD_WAIT + "\n" + record(ARRIVED), "unknown", "locate_effect_unconfirmed")
        self.check(LINE, record({**ARRIVED, "schemaVersion": 2}), "unknown", "locate_effect_unconfirmed")
        foreign = native(body_action(rid="foreign_request"), record(ARRIVED))
        unknown = gameplay_receipt(body_action(), foreign, BODY)
        self.assertEqual((unknown.status, unknown.request_id), ("unknown", "test_team"))

    def test_legacy_grammar_is_scoped_to_the_requested_action(self):
        line = "/mycli locate tp 舟行"
        self.check(line, OLD_OK, "completed", "arrived")
        self.check(line, record(ARRIVED), "completed", "arrived", echo=line + " --json")
        self.check(line, OLD_WAIT, "rejected", "cooldown")
        self.check(line, OLD_OK + "\n" + OLD_WAIT, "unknown", "locate_effect_unconfirmed")
        self.check(line, OLD_OK.replace("舟行", "同行"), "unknown", "locate_effect_unconfirmed")
        self.check(line, "队友不在线或不可定位；打开技能罗盘。", "rejected", "unknown_or_hidden")
        self.check(line, OLD_OK + "\nMC_LOCATE {", "unknown", "locate_effect_unconfirmed")
        self.check("/mycli locate tp 2 3 4", "用法：/mycli locate list [页码] --json；", "rejected", "invalid_arguments")
        self.assertEqual(structured_command(body_action(line)).args["line"], line + " --json")
        for other in ("/mycli locate info 舟行", "/mycli locate list --json",
                      line + " --help", line + " --dry-run", "/mycli goto guild"):
            a = body_action(other)
            self.assertFalse(team_travel(a))
            self.assertEqual(structured_command(a), a)

    def test_guild_slot_mutation_is_not_a_completed_objective(self):
        line = "/mycli guild accept tm_mine"
        result = self.check(line, "已接公会委托：测试", "completed", "contract_accepted")
        self.assertFalse(result.data["receipt"]["goalCompleted"])
        self.check(line, "暂不能接取此委托：exam_contract_incompatible；", "rejected", "exam_contract_incompatible")
        self.check(line, "已有在途委托「路线」", "rejected", "another_contract_active")
        abandon = "/mycli guild abandon tm_mine"
        self.check(abandon, "已放弃「测试」，本次进度清零；可重新接单。", "completed", "contract_abandoned")
        self.check(abandon, "[active_id_mismatch] 已保留当前委托", "rejected", "active_id_mismatch")
        self.check(abandon, "no receipt", "unknown", "guild_effect_unconfirmed")


class Ready:
    attached = False

    def __init__(self, *_args):
        pass

    def state(self):
        return "ready"

    async def run(self, *, on_attached=None):
        pass


class HostedTravelTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.config = self.root / "role.json"
        self.config.write_text(json.dumps({
            "bodyId": BODY, "ownerId": "test-owner", "name": "QaTraveler", "serverId": "qa",
            "endpoint": "http://127.0.0.1:1/mcp", "tokenFile": str(self.root / "unused"),
            "journalDirectory": str(self.root),
        }), encoding="utf-8")
        self.calls = []
        self.answer = record(ARRIVED)

    async def call(self, request, line=LINE, op="act"):
        config, journal, body = hosted.load_body(self.config)
        frames = []
        message = {"id": "test", "request_id": request, "op": op}
        if op == "act" and isinstance(line, dict):
            message.update(verb="adventure_action", args=line)
        elif op == "act":
            message.update(verb="command", args={"line": line})

        async def execute(action):
            if action.verb == "native":
                self.calls.append((action.request_id, action.args["kind"]))
                return ActionReceipt(request_id=action.request_id, verb="native", status="rejected", terminal=True,
                                     text="meet_character: cooldown", data={"adventure": {"kind": "meet_character",
                                     "effect": "refused", "records": [{"type": "MC_LOCATE", "value": COOLDOWN}]}})
            self.calls.append((action.request_id, action.args["line"]))
            return native(action, self.answer)

        async def result(rid):
            self.calls.append(("result", rid))
            return native(body_action(LINE, rid), self.answer)

        with (patch.object(body, "act", execute), patch.object(body, "result", result),
              patch.object(body, "_tools", return_value={"lua"}),
              patch.object(hosted, "load_body", return_value=(config, journal, body)),
              patch.object(hosted, "Control", Ready), patch.object(hosted, "send", frames.append),
              patch.object(hosted.sys, "stdin", io.StringIO(json.dumps(message) + "\n"))):
            await hosted.serve(self.config)
        return next(f for f in frames if f.get("id") == "test")["result"]

    async def test_alias_change_and_different_target_both_skip_until_the_deadline(self):
        self.assertEqual((await self.call("first_travel"))["status"], "completed")
        for i, other in enumerate(("/mycli 找队友 传送 舟行", "/mycli locate tp nearest", LINE.replace(TARGET, OTHER))):
            rid = "skipped_" + str(i)
            gate = await self.call(rid, other)
            self.assertEqual((gate["status"], gate["request_id"], gate["previous_request_id"], gate["reason"]),
                             ("blocked_by_safety", rid, "first_travel", "cooldown"))
            self.assertTrue(0 < gate["retry_after_ms"] <= 20000)
            self.assertEqual(await self.call(rid, op="result"), gate)
        db = hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            first, start = GoalAttempts(db, BODY).original(TEAM_GOAL)
            self.assertEqual(first, "first_travel")
            self.assertIsNone(GoalAttempts(db, OTHER).duplicate(TEAM_GOAL, 0))
            self.assertIsNone(GoalAttempts(db, BODY, lambda: start + 20).duplicate(TEAM_GOAL, 0))
        finally:
            db.close()
        self.assertEqual(self.calls, [("first_travel", LINE)])

    async def test_missing_receipt_only_recovers_by_original_id_and_does_not_reset_wait(self):
        self.answer = "missing"
        self.assertEqual((await self.call("lost_travel"))["status"], "unknown")
        gate = await self.call("skipped_lost", "/mycli locate tp nearest")
        self.assertEqual(gate["next_safe_args"], {"requestId": "lost_travel"})
        self.answer = record(COOLDOWN)
        proof = await self.call("lost_travel", op="result")
        self.assertEqual((proof["status"], proof["retry_after_ms"]), ("rejected", 17000))
        self.assertEqual(await self.call("lost_travel", op="result"), proof)
        self.assertEqual(await self.call("skipped_lost", op="result"), gate)
        self.assertEqual((await self.call("next_travel"))["reason"], "cooldown")
        self.assertEqual(self.calls, [("lost_travel", LINE), ("result", "lost_travel")])

    async def test_native_and_command_share_the_same_spell(self):
        native_action = {"kind": "meet_character", "targetUuid": TARGET}
        self.assertEqual((await self.call("native_a1", native_action))["status"], "rejected")
        gate = await self.call("command_a2", LINE.replace(TARGET, OTHER))
        self.assertEqual(gate["previous_request_id"], "native_a1")
        self.assertTrue(0 < gate["retry_after_ms"] <= 17000)
        native_gate = await self.call("native_a3", {**native_action, "targetUuid": OTHER})
        self.assertEqual(native_gate["reason"], "cooldown")
        self.assertEqual(self.calls, [("native_a1", "meet_character")])

    async def test_pre_upgrade_pending_attempt_protects_against_alias_changes(self):
        db = hosted.ActionJournal(self.root / "cortico-actions.sqlite3")
        try:
            db.begin(BODY, body_action("/mycli locate tp 舟行", "old_travel"))
        finally:
            db.close()
        gate = await self.call("alias_change")
        self.assertEqual(gate["previous_request_id"], "old_travel")
        self.assertEqual(self.calls, [])

    async def test_unconfirmed_contract_does_not_dispatch_or_misattribute_a_new_intent(self):
        self.answer = "missing"
        first = await self.call("guild_old", "/mycli guild abandon tm_mine")
        self.assertEqual(first["status"], "unknown")
        next_action = await self.call("guild_new", "/mycli guild accept tm_mine")
        self.assertEqual((next_action["request_id"], next_action["previous_request_id"]), ("guild_new", "guild_old"))
        self.assertEqual(await self.call("guild_new", op="result"), next_action)
        self.assertEqual(len(self.calls), 1)

class LocalMeeting(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        from datetime import datetime, timezone
        from types import SimpleNamespace
        from team_travel import already_met
        self.run_gate = already_met
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.start = self.now.timestamp()
        self.last = {**ARRIVED, "type":"MC_LOCATE", "sampledAt":datetime.fromtimestamp(
            self.start - 40, timezone.utc).isoformat()}
        self.old = ActionReceipt(request_id="old_meeting", verb="command", status="completed", terminal=True,
                                 data={"kind":"gameplay_command","receipt":self.last})
        self.checks = []
        self.attempts = SimpleNamespace(body_id=BODY, clock=lambda:self.start,
            original=lambda _:("old_meeting", self.now.timestamp()-40),
            journal=SimpleNamespace(receipt=lambda actor, prior: self.old if (actor, prior)==(BODY,"old_meeting") else None))
        self.peer = {**ARRIVED["targetPosition"], "kind":"player", "live":True, "uuid":TARGET, "name":"HostTwo",
                     "sameWorld":True, "distance":2.5}
        self.info = {"actorUuid":BODY, "action":"info", "ok":True, "sampledAt":self.now.isoformat(),
                     "character":self.peer}
        self.gen = 8
        self.scope = {"worldKey":HERE["dimension"]}
        self.s = SimpleNamespace(raw={"facts":{"workPending":False,"sampledAt":int(self.start*1000)}, "battlefield":None},
            health=20,max_health=20,life_state="alive",position=HERE.copy(),entities=[])
        async def snapshot():
            return self.s
        async def read(a):
            self.assertEqual(a.verb,"command")
            self.checks.append(a.args["line"])
            return native(a, record(self.info))
        self.body=SimpleNamespace(snapshot=snapshot,act=read,observation_scope=lambda snap:self.scope,
                                  port=SimpleNamespace(generation=lambda:self.gen))

    async def gate(self, line=LINE):
        return await self.run_gate(self.body, self.attempts, body_action(line, "new_visit"))

    async def test_arrived_and_still_nearby_is_not_another_arrival(self):
        result=await self.gate()
        self.assertEqual(self.checks,[f"/mycli locate info {TARGET} --json"])
        self.assertEqual(result.request_id,"new_visit")
        self.assertEqual(result.status,"blocked_by_safety")
        self.assertEqual(result.data["reason"],"already_near_teammate")
        self.assertTrue(result.terminal and result.data["dispatchSkipped"])
        self.assertFalse(result.data["effectsApplied"] or result.retry_allowed)
        self.assertEqual(result.data["previousRequestId"],"old_meeting")
        self.assertEqual(result.data["targetUuid"],TARGET)
        self.assertNotIn("receipt",result.data)

    async def test_native_block_position_is_not_the_location_distance_origin(self):
        # Same relative offset as three genuine one-block arrivals on 2026-12-29.
        # The cell corner would instead measure sqrt(.5) and miss by .293.
        for x, z in ((-544.5,-407.5), (12.5,1.5)):
            here = {**HERE, "x":x, "z":z}
            there = {**here, "x":x-1}
            self.old.data["receipt"].update(actualPosition=here,targetPosition=there)
            self.peer.update(**there, distance=1.)
            feet = [int(x-.5), 117, int(z-.5)]
            self.s.position = {k:float(v) for k,v in zip("xyz",feet)}
            self.s.raw["facts"]["position"] = feet
            result=await self.gate()
            self.assertEqual(result.data["reason"],"already_near_teammate")
            self.assertEqual(result.data["distance"],1.)
            for stale in (None, [feet[0]+1,117,feet[2]], [float(v) for v in feet]):
                with patch.dict(self.s.raw["facts"],{"position":stale}):
                    self.assertIsNone(await self.gate())
            for change in ({"distance":2.51},{"distance":0.2},{"uuid":OTHER},{"x":x-1.6,"distance":1.6}):
                with patch.dict(self.peer,change):
                    self.assertIsNone(await self.gate())
            self.s.raw["facts"]["position"] = [feet[0]+1,117,feet[2]]
            self.s.position["x"] += 1
            self.assertIsNone(await self.gate())

    async def test_names_and_native_meet_are_resolved_not_guessed(self):
        self.assertTrue(await self.gate(LINE.replace(TARGET,"HostTwo")))
        self.assertFalse(await self.gate(LINE.replace(TARGET,"HostThree")))
        action=BodyAction(verb="native",name="adventure_action",request_id="native_meeting",
                          args={"kind":"meet_character","targetUuid":TARGET})
        self.assertTrue(await self.run_gate(self.body,self.attempts,action))
        self.peer["uuid"]=OTHER
        self.assertFalse(await self.gate(LINE.replace(TARGET,"HostTwo")))
        self.assertTrue(all(" locate info " in l for l in self.checks))

    async def test_never_use_first_visit_stale_failed_or_unknown_arrival(self):
        for status in ("unknown","rejected","accepted","failed","blocked_by_safety"):
            with patch.object(self,"old",self.old.model_copy(update={"status":status})):
                self.assertFalse(await self.gate())
        for change in ({"actorUuid":OTHER},{"targetUuid":BODY},{"legacy":True},{"arrivalConfirmed":False},
                       {"ok":0},{"status":"refused"},{"sampledAt":"bad"},{"schemaVersion":True}):
            with patch.dict(self.last,change):
                self.assertFalse(await self.gate())
        self.assertFalse(await self.gate(LINE.replace(TARGET,"nearest")))
        self.assertFalse(await self.gate(LINE.replace(TARGET,OTHER)))
        self.start+=125
        self.assertFalse(await self.gate())
        self.assertEqual(self.checks,[])

    async def test_leave_combat_damage_other_world_and_busy_to_the_original_spell(self):
        for change in ({"life_state":"dead"},{"health":17},{"position":dict(HERE,y=120)},{"entities":[{}]}):
            key,val=next(iter(change.items()))
            with patch.object(self.s,key,val):
                self.assertFalse(await self.gate())
        for change in ({"workPending":True},{"workPending":None},{"sampledAt":1}):
            with patch.dict(self.s.raw["facts"],change):
                self.assertFalse(await self.gate())
        for change in ({"instanceId":"new-room"},{"worldKey":"minecraft:the_nether"}):
            with patch.dict(self.scope,change):
                self.assertFalse(await self.gate())
        with patch.dict(self.s.raw,{"battlefield":{"threats":[{}]}}):
            self.assertFalse(await self.gate())
        self.assertEqual(self.checks,[])

    async def test_decline_stale_ambiguous_or_moved_peer_evidence(self):
        for change in ({"actorUuid":OTHER},{"action":"tp"},{"sampledAt":"bad"},{"ok":False},{"schemaVersion":2}):
            with patch.dict(self.info,change):
                self.assertFalse(await self.gate())
        for change in ({"kind":"companion"},{"uuid":OTHER},{"live":False},{"sameWorld":False},
                       {"dimension":"minecraft:aincrad"},{"distance":True},{"distance":-1},{"distance":2.6},
                       {"distance":.2},{"x":-389.5},{"z":float("nan")},{"y":"117"}):
            with patch.dict(self.peer, change):
                self.assertFalse(await self.gate())

    async def test_lookup_cannot_survive_rebind_wrong_command_or_read_id(self):
        for why in ("epoch","mismatched","duplicate","command","expired"):
            async def changed(a):
                if why=="epoch": self.gen+=1
                if why=="expired": self.start+=4
                out=record(self.info)
                if why=="duplicate": out+="\n"+out
                if why=="mismatched": a=body_action(a.args["line"],"other_rid")
                return native(a,out,LINE if why=="command" else None)
            self.body.act=changed
            self.assertFalse(await self.gate())
