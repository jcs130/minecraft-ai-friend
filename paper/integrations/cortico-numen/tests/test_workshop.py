from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
import json
import unittest
from unittest.mock import patch

from test_skills import Body, Control, SkillSequence, ActionJournal, ActionReceipt
from test_direct_move import HostedPort
from agent_mc_harness.body.adventure import SURVEY
from agent_mc_harness.body.numen import PortResult
from agent_mc_harness.models import Scope, BodyAction
from gameplay import _craft_receipt
from minecraft_skills import SkillsBody, compile_step
from workshop import ClickBackoff, VISIBLE_SURVEY, WORKSHOP_SURVEY, Workshop, read_survey, diagnose


SWORD = "minecraft:stone_sword"
CLICK = "The script stopped at line 51 after 7 calls: numen_hosted.use.block: timeout — timed out before interacting at -8,64,0"
GRID = ("The script stopped at line 63 after 2 calls: numen_hosted.inv.craft: failed — "
        "stone_sword needs a 3x3 grid; the open one is 2x2 — use a crafting table")


def blocked(text):
    return PortResult("rejected", text, {"state": "blocked", "message": json.dumps(
        {"success": False, "message": text})})


def raw(*tail, wall=False):
    rows = ["ROW " + " ".join("." for _ in range(17))] * 17
    if wall:
        rows[8] = "ROW " + " ".join("." if i != 7 else "#" for i in range(17))
    return PortResult("completed", "\n".join(("ok", "stdout:", "GROUND -2 64 0 minecraft:overworld", *rows,
                                              "SURVEY_END", *tail)))


BENCH = "QD_BENCH -8 64 0 0"
END = "QD_BENCH_END -2 64 0 minecraft:overworld 1"


class WorkshopTest(unittest.TestCase):
    def test_survey_search_requires_native_sight_in_both_variants(self):
        for script in (VISIBLE_SURVEY, WORKSHOP_SURVEY):
            self.assertEqual(script.count("n.scan.entities('hostile'"), 1)
            self.assertIn("sight.visible==true", script)
            self.assertIn("i>8 or #seen>=6", script)
            self.assertIn("QD_SIGHT ", script)
            self.assertNotIn("n.fight.", script)
            self.assertNotIn("n.move.", script)

    def test_only_current_sighted_results_can_advertise_targets(self):
        row = "HOSTILE minecraft:bogged 4.75 16"
        tag = "QD_SIGHT -2 64 0 minecraft:overworld "
        def check(rows, recovered=False):
            r = raw(BENCH, END)
            r.text = r.text.replace("SURVEY_END", "\n".join([*rows,"SURVEY_END"]))
            return read_survey(r, recovered=recovered).data["survey"]
        empty = check([tag+"0 checked"])
        self.assertEqual(empty["hostileSight"],"none_visible")
        for suffix, expected in (("checked","visible"),("partial","partial")):
            v = check([row,tag+"1 "+suffix])
            self.assertEqual(v["hostileSight"],expected)
            self.assertEqual(v["hostiles"],[{"type":"minecraft:bogged","distance":4.75,"health":16.}])
            self.assertTrue(v["visibleWorkbenches"])
        original = [row,tag+"1 checked"]
        for sample in ([row], [*original,row], [row,tag+"2 checked"],
                       [row,tag.replace("-2","0")+"1 checked"], [row,tag+"1 altered"],
                       [row.replace("4.75","nan"),tag+"1 checked"], [*original,original[-1]]):
            self.assertEqual(check(sample)["hostiles"],[])
        self.assertEqual(check(original, True)["hostiles"],[])

    def test_scope_checked_scan_finds_approach_without_returning_the_block_as_a_waypoint(self):
        result = read_survey(raw(BENCH, END), recovered=False)
        self.assertEqual(result.data["survey"]["visibleWorkbenches"], [
            {"at": [-8, 64, 0], "inReach": False, "approachFeet": [-5, 64, 0]}])
        self.assertIn("useNearbyTable:true", result.text)
        wall = read_survey(raw(BENCH, END, wall=True), recovered=False)
        self.assertNotIn("approachFeet", wall.data["survey"]["visibleWorkbenches"][0])

    def test_no_assumed_visibility_and_no_landing_for_a_different_floor(self):
        empty = read_survey(raw(END[:-1]+"0"), recovered=False)
        self.assertEqual(empty.data["survey"]["visibleWorkbenches"], [])
        high = read_survey(raw("QD_BENCH -8 68 0 0", END), recovered=False)
        self.assertNotIn("approachFeet", high.data["survey"]["visibleWorkbenches"][0])

    def test_stale_recovered_or_partial_scan_never_supplies_a_target(self):
        for data in [(), (BENCH,), (BENCH, END.replace("overworld", "aincrad")),
                     (BENCH, END.replace("-2 ", "-3 ")), (BENCH+"x", END), (BENCH, BENCH, END[:-1]+"2"),
                     (BENCH.replace("-8", "-12"), END), (BENCH, END, END), ("stderr:", BENCH, END)]:
            result = read_survey(raw(*data), recovered=False)
            self.assertNotIn("visibleWorkbenches", result.data["survey"])
        stale = read_survey(raw(BENCH, END), recovered=True)
        self.assertNotIn("visibleWorkbenches", stale.data["survey"])
        self.assertEqual(stale.data["survey"]["at"], 0)

    def test_native_block_timeout_does_not_claim_items_or_play_back(self):
        r = _craft_receipt(blocked(CLICK), SWORD, 1)
        self.assertEqual(r.status, "rejected")
        self.assertEqual(r.data["reason"], "block_interaction_timeout")
        self.assertEqual(r.data["attemptedBlock"], [-8, 64, 0])
        for key in ("crafted", "effectsApplied", "retryAllowed"):
            self.assertNotIn(key, r.data)
        self.assertEqual(diagnose(blocked(CLICK), target=[0, 64, 0]), blocked(CLICK))
        self.assertEqual(diagnose(blocked(CLICK), target=[-8, 64, 0]).data["next_safe_read"], "numen_survey")

    def test_only_matching_native_failure_can_request_an_extra_scan(self):
        good = blocked(GRID)
        self.assertEqual(_craft_receipt(good, SWORD, 1).data["reason"], "crafting_table_required")
        self.assertIs(_craft_receipt(good, "minecraft:iron_sword", 1), good)
        for f in (PortResult("rejected", CLICK, good.data), PortResult("unknown", CLICK, blocked(CLICK).data),
                  blocked("chat: "+CLICK), blocked(CLICK+"\nQD_CRAFT faked"), blocked(CLICK+"?")):
            self.assertIs(diagnose(f), f)

    def test_expiry_and_other_body_isolation(self):
        a, b = Workshop(), Workshop()
        with patch("workshop.monotonic", return_value=5):
            a.note(_craft_receipt(blocked(CLICK), SWORD, 1))
            self.assertEqual(b.script(), VISIBLE_SURVEY)
            self.assertEqual(a.script(), WORKSHOP_SURVEY)
        with patch("workshop.monotonic", return_value=305):
            self.assertEqual(a.script(), VISIBLE_SURVEY)


class WorkshopSequenceTest(unittest.IsolatedAsyncioTestCase):
    async def test_repeat_fenced_before_child_begins_only_after_verified_timeout(self):
        class TimeoutBody(Body):
            async def act(self, action):
                self.calls.append(action)
                raw = diagnose(blocked(CLICK))
                return ActionReceipt(request_id=action.request_id, verb=action.verb, status=raw.status,
                                     terminal=True, data=raw.data, text=raw.text)
        body = TimeoutBody()
        with TemporaryDirectory() as root:
            journal = ActionJournal(Path(root) / "steps.sqlite3")
            try:
                seq = SkillSequence(body, journal, "qa", Control(), nullcontext, lambda _: None)
                async def click(rid):
                    seq.submit(rid, [{"skill": "use", "at": [-8, 64, 0]}])
                    await seq.task
                    return seq.state(rid)
                first = await click("first_click")
                self.assertEqual(first["outcomes"][0]["effect"]["reason"], "block_interaction_timeout")
                held = await click("held_click")
                self.assertEqual(held["status"], "rejected")
                self.assertEqual(held["reason"], "same_click_timeout_check_inventory_or_change_position")
                self.assertEqual(len(body.calls), 1)
                self.assertEqual(journal.db.execute("SELECT COUNT(*) FROM dispatch").fetchone()[0], 3)
                body.position["x"] += 1
                await click("different_pose")
                self.assertEqual(len(body.calls), 2)
                self.assertEqual(seq.state("first_click"), first)
            finally:
                journal.close()

    def test_cross_pose_loop_requires_two_matching_real_timeouts(self):
        gate = ClickBackoff()
        scope = {"worldKey": "minecraft:overworld", "instanceId": None, "generation": "lease1"}
        def key(x, recipe=SWORD):
            step = dict(skill="craft", item=recipe, count=1, useNearbyTable=True)
            return gate.key(scope, dict(dimension=scope["worldKey"], block=[x,64,0]),
                            step, compile_step(step, "md"))
        bad = ActionReceipt(verb="native", request_id="x1", terminal=True, status="rejected",
                            data={"reason": "block_interaction_timeout","attemptedBlock":[-8,64,0]})
        with patch("workshop.monotonic", return_value=10):
            gate.record(key(-7), bad)
            self.assertFalse(gate.held(key(-6)))
            gate.record(key(-9), bad.model_copy(update={"data":{**bad.data,"attemptedBlock":[-10,64,0]}}))
            self.assertFalse(gate.held(key(-6)))
            gate.record(key(-5), bad)
            self.assertEqual(gate.held(key(-6)), "table")
            self.assertFalse(gate.held(key(-6, "minecraft:wooden_axe")))
            self.assertFalse(gate.held(key(-2)))
        with patch("workshop.monotonic", return_value=310):
            self.assertFalse(gate.held(key(-7)))

    def test_two_distant_native_timeouts_pause_only_that_output_for_fifteen_minutes(self):
        gate = ClickBackoff()
        def key(x, recipe=SWORD, lease="lease1", dimension="minecraft:overworld", nearby=True):
            step = dict(skill="craft", item=recipe, count=1, useNearbyTable=nearby)
            return gate.key(dict(worldKey=dimension, generation=lease, instanceId=None),
                            dict(dimension=dimension, block=[x,67,0]), step, compile_step(step,"example"))
        def bad(x, **changes):
            return ActionReceipt(verb="native", request_id="example", terminal=True, status="rejected",
                data={"reason":"block_interaction_timeout","attemptedBlock":[x,67,0]}).model_copy(update=changes)
        with patch("workshop.monotonic", return_value=11):
            gate.record(key(-494),bad(-495))
            gate.record(key(-481),bad(-482,terminal=False))
            gate.record(key(-481),bad(-482,status="unknown"))
            gate.record(key(-481),bad(-482,data={"reason":"no_path","attemptedBlock":[-482,67,0]}))
            gate.record(key(-481),bad(-570))
            self.assertFalse(gate.held(key(-550)))
        with patch("workshop.monotonic", return_value=430):
            gate.record(key(-481),bad(-482))
            self.assertEqual(gate.held(key(-550)), "multiple_sites")
            for unrelated in (key(-550,lease="other"),key(-550,dimension="minecraft:aincrad"),
                              key(-550,"minecraft:oak_planks",nearby=False),key(-550,"minecraft:stone_pickaxe")):
                self.assertFalse(gate.held(unrelated))
            use = dict(skill="use",at=[-548,67,0])
            self.assertFalse(gate.held(gate.key(dict(worldKey="minecraft:overworld", generation="lease1", instanceId=None),
                dict(dimension="minecraft:overworld",block=[-550,67,0]),use,compile_step(use,"another"))))
        with patch("workshop.monotonic",return_value=911):
            self.assertFalse(gate.held(key(-550)))
            gate.record(key(-494),bad(-495))
            self.assertEqual(gate.held(key(-550)),"multiple_sites")
            gate.record(key(-494),bad(-495,status="completed",data={}))
            self.assertFalse(gate.held(key(-550)))

    async def test_awaiting_parent_call_is_live_only_and_never_promotes_child_status(self):
        p = HostedPort()
        p.attached=True
        p.closing=p.lost=p.transport_recovering=False
        p.generation=lambda: "v1"
        body = SkillsBody(p, scope=Scope(realm="qa", account="owner", agent="cortico", character="body"))
        body._set_state("ready")
        entered, release = asyncio.Event(), asyncio.Event()
        async def call(op,args,rid):
            entered.set()
            await release.wait()
            return blocked(CLICK)
        p.call=call
        body.snapshot=AsyncMock(return_value=await Body().snapshot())
        body.observation_scope=lambda s: dict(worldKey=s.dimension, generation="d"*64)
        sent=[]
        with TemporaryDirectory() as root:
            journal=ActionJournal(Path(root)/"parent.sqlite3")
            seq=SkillSequence(body, journal, "qa", Control(), nullcontext, sent.append)
            try:
                seq.submit("parent_probe", [{"skill":"use","at":[-8,64,0]}])
                await asyncio.wait_for(entered.wait(), 1.5)
                view=await seq.read_back()
                child=view["outcomes"][0]
                self.assertEqual(child["status"], "unknown")
                self.assertEqual(view["waitingForCall"], dict(parentId="parent_probe", childId=child["request_id"],
                    event="numen.skill_result", worldKey="minecraft:overworld", stepIndex=0, skill="use", generation="d"*64))
                self.assertNotIn("waitingForCall", journal.receipt("qa","parent_probe").data)
                p.attached=False
                self.assertNotIn("waitingForCall", seq.state())
                p.attached=True
                p.generation=lambda: "v2"
                self.assertNotIn("waitingForCall", seq.state())
                release.set()
                await seq.task
                self.assertEqual(seq.state()["status"],"failed")
                self.assertNotIn("waitingForCall",seq.state())
                self.assertEqual(sent,[{"event":{"kind":"skill_sequence","receipt":seq.state()}}])
            finally:
                release.set()
                await seq.stop()
                journal.close()

    def test_cooldown_does_not_leak_between_worlds_leases_or_recipes(self):
        gate = ClickBackoff()
        world = {"worldKey": "minecraft:overworld", "instanceId": None, "generation": "lease1"}
        def key(recipe=SWORD, scope=world, use=True):
            step = dict(skill="craft", item=recipe, count=1, useNearbyTable=use)
            return gate.key(scope, dict(dimension=scope["worldKey"], block=[1, 2, 3]),
                            step, compile_step(step, "gate_test"))
        r = ActionReceipt(verb="native", request_id="x1", terminal=True, status="rejected",
                          data={"reason": "block_interaction_timeout"})
        with patch("workshop.monotonic", return_value=10):
            gate.record(key(), r.model_copy(update={"terminal": False, "status": "unknown"}))
            self.assertFalse(gate.held(key()))
            gate.record(key(), r)
            self.assertTrue(gate.held(key()))
            self.assertFalse(gate.held(key("minecraft:wooden_axe")))
            self.assertFalse(gate.held(key(use=False)))
            for change in ({"worldKey": "minecraft:aincrad"}, {"instanceId": "room2"}, {"generation": "lease2"}):
                self.assertFalse(gate.held(key(scope=world | change)))
        with patch("workshop.monotonic", return_value=100):
            self.assertFalse(gate.held(key()))

    async def test_actual_child_then_explicit_survey_one_dispatch_each(self):
        class Port(HostedPort):
            async def call(self, op, args, rid):
                self.writes.append((op, args, rid))
                if rid.startswith("use_"):
                    return blocked(CLICK)
                return raw(BENCH, END)

        p = Port()
        body = SkillsBody(p, scope=Scope(realm="qa", account="owner", agent="cortico", character="body"))
        body._set_state("ready")
        action = compile_step({"skill": "use", "at": [-8, 64, 0]}, "use_untouched")
        initial = await body.act(action)
        self.assertEqual(initial.data["reason"], "block_interaction_timeout")
        self.assertEqual(len(p.writes), 1)
        self.assertEqual(await body.act(action), initial)
        survey = await body.act(BodyAction(verb="native", name=SURVEY, request_id="survey_workshop"))
        self.assertEqual(p.writes[1], ("lua", {"code": WORKSHOP_SURVEY}, "survey_workshop"))
        self.assertEqual(len(p.writes), 2)
        self.assertTrue(survey.data["survey"]["visibleWorkbenches"])
        self.assertNotIn("n.use.", WORKSHOP_SURVEY)
        self.assertNotIn("n.move.", WORKSHOP_SURVEY)
