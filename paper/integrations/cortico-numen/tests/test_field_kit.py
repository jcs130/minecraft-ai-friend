"""Hosted dispatch samples. All accounts, receipts, inventories and clocks are local fixtures."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase, TestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from test_dialogue_evidence import BODY, OWNER
from test_rejoin import RejoinSession
from agent_mc_harness.models import ActionReceipt, BodyAction
import field_kit
import gameplay
import hosted
import tracked_travel as travel

WAIT = "探矿术请稍等 5 秒再试。"
REMAIN = "探矿术冷却还剩 12 秒；等冷却结束再探测，不必连续重发命令。"
MISS = "周围 26 格内未发现这种矿脉；未耗魔或冷却。先沿安全矿道换一片区域，或 /mycli cast prospect all 探测其他种类。"
FOUND = ("✦ 探矿术找到铜矿：dimension=minecraft:overworld X=-2 Y=63 Z=416 ore=minecraft:copper_ore（方块坐标）。",
         "范围 26 格，挖矿等级 9；从你当前位置连向矿块的粒子引导线持续 12 秒；消耗 6 魔力，冷却 30 秒。")
DENY = ("你是倒地、尚未死亡，背包装备没有掉落；不能移动、攻击或施法。队友在4格内停留10秒，或清完本层/本室即可复活；全队倒下才撤离。",
        "MC_TRIAL_RESCUE status=denied reason=downed radius=4 seconds=10")


def command(line, rid="test_own_01"):
    return BodyAction(request_id=rid, verb="command", args={"line": "/mycli " + line})


def echo(action, lines):
    return ('ok · 1 call · 0 s\nreturned: {numen_command_receipt = {command = "'
            + action.args["line"] + '", output = {"' + '", "'.join(lines)
            + '"}, result = 1}}\nstdout:\n' + "\n".join(lines))


def result(action, text):
    return ActionReceipt(request_id=action.request_id, verb=action.verb, status="completed",
                         terminal=True, text=text, data={"id": action.request_id})


class Kit(TestCase):
    def inventory(self, *items):
        return field_kit.carried({"inventory": [{"itemId": "minecraft:" + k, "count": c} for k, c in items]})

    def test_only_bow(self):
        info = self.inventory(("bow", 1), ("shield", 1), ("iron_pickaxe", 1))
        self.assertEqual(info["arrows"], 0)
        self.assertEqual(info["melee"], [])
        self.assertEqual(info["nextRead"], "/mycli arena stash summary --json")

    def test_carried_not_equipped(self):
        info = self.inventory(("iron_sword", 1), ("arrow", 48), ("bow", 1))
        self.assertNotIn("nextRead", info)
        self.assertEqual(info["melee"], ["minecraft:iron_sword"])
        self.assertEqual(info["arrows"], 48)
        self.assertNotIn("nextRead", self.inventory(("iron_axe", 1)))
        self.assertNotIn("nextRead", self.inventory(("bow", 1), ("spectral_arrow", 1)))
        self.assertIsNone(self.inventory(("bow", True)))

    def test_no_private_inventory_assumptions(self):
        a = BodyAction(verb="inventory", request_id="test_own_01", args={})
        view = dict(request_id="test_own_01", verb="inventory", status="completed", terminal=True, data={"inventory":[]})
        for bad in ({"terminal": False}, {"status":"failed"}, {"request_id":"someone"}, {"data":{}}, {"verb":"move"}):
            self.assertNotIn("fieldKit", field_kit.project_kit(a, {**view, **bad}))
        self.assertEqual(next(iter(field_kit.project_kit(a, view))), "fieldKit")

    def test_slot_mapping_without_names(self):
        lines = ["MC_STASH slot=74 id=minecraft:arrow count=48 name=- enchants=-",
                 "MC_STASH slot=90 id=minecraft:iron_sword count=1 name=custom_name enchants=- tier=2",
                 "MC_STASH_SUMMARY occupied=2/54 page=2 pages=10 capacity=540"]
        cmd = "/mycli arena stash list 2"
        got = field_kit.stash_guide(cmd, lines)
        self.assertEqual(got["examples"]["melee"][0]["slot"], 90)
        self.assertNotIn("custom_name", str(got))
        self.assertEqual(got["examples"]["arrows"][0]["count"], 48)
        for bad in (lines[:-1], lines[1:], lines + lines, [lines[0], lines[0], lines[-1]],
                    [lines[0].replace("74","9"), *lines[1:]]):
            self.assertIsNone(field_kit.stash_guide(cmd, bad))
        self.assertIsNone(field_kit.stash_guide(cmd[:-1]+"3", lines))

    def test_finding_is_not_taking(self):
        cmd = "/mycli arena stash "
        guide = field_kit.stash_guide(cmd+"take iron_sword", [])
        self.assertEqual(guide["nextRead"], cmd+"find minecraft:iron_sword")
        row = "【个人箱】minecraft:iron_sword 共 2 件，页码 [1,2]。含同 ID 自定义物品，请用 /mycli arena stash list <页码> 核对。"
        self.assertEqual(field_kit.stash_guide(guide["nextRead"], [row])["nextRead"], cmd+"list 1")
        self.assertIsNone(field_kit.stash_guide(guide["nextRead"], ["<Bob> " + row]))
        self.assertIsNone(field_kit.stash_guide(cmd+"take 1 1", [row]))
        self.assertEqual(field_kit.stash_guide(cmd+"page 2", [])["nextRead"], cmd+"list 2")

    def test_overview(self):
        cats = {"weapons":{"pages":[4,5]}, "armor":{"pages":[]}, "consumables":{"pages":[3]}}
        def view():
            item = dict(pageSize=54,pageCount=10,capacity=540,categories=cats)
            return field_kit.stash_guide("/mycli arena stash summary --json", ["MC_STASH_OVERVIEW " + json.dumps(item)])
        self.assertEqual(view()["nextRead"], "/mycli arena stash list 4")
        for bad in ([False], [11], [0], "4", ["1"]):
            cats["weapons"]["pages"] = bad
            self.assertIsNone(view())

    def test_denial_source(self):
        a = command("goto arena")
        line = echo(travel.tracked_command(BODY, a), DENY)
        project = lambda s: travel.project_travel(BODY, a, result(a, s))
        self.assertEqual(project(line).status, "rejected")
        self.assertFalse(project(line).data["effectsApplied"])
        for s in (line.replace("arena","guild"), line.replace("radius=4", "radius=5"),
                  line.replace("ok ·", "failed ·"), line + "\nstderr:\n", line + "\nextra", "\n".join(DENY),
                  line.replace("numen_command_receipt", "chat"), line.replace("stdout:\n","stdout:\nplayer ")):
            self.assertEqual(project(s).status, "unknown")
        other = command("goto arena", "other_02")
        self.assertEqual(travel.project_travel(BODY, other, result(other, line)).status, "unknown")

    def test_prospect_scope(self):
        a = command("cast prospect iron")
        for rows in ((WAIT,), (REMAIN,), (MISS,), FOUND):
            r = gameplay.gameplay_receipt(a, result(a, echo(a, rows)), BODY)
            self.assertEqual(r.retry_after_ms, {WAIT:5000, REMAIN:12000, MISS:5000, FOUND[0]:30000}[rows[0]])
            self.assertEqual(r.status, "completed" if rows == FOUND else "rejected")
        for bad in (echo(a,[WAIT, WAIT]), echo(a,[WAIT])+ "\nstderr:\nbad",
                    echo(command("cast prospect all"),[WAIT]), "stdout:\n"+WAIT, echo(a,["<npc> "+WAIT])):
            r = gameplay.gameplay_receipt(a, result(a, bad), BODY)
            self.assertNotEqual((r.data or {}).get("kind"), "prospect_scan")


class History(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        f = Path(tmp.name) / "seat.json"
        f.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER, tokenFile="unused",
                                     serverId="test", name="Test", journalDirectory=tmp.name)))
        _, self.journal, self.body = hosted.load_body(f)
        self.addCleanup(self.journal.close)
        self.session = self.body.port.session = RejoinSession()
        self.addAsyncCleanup(self.body.destroy)
        await self.body.spawn()
        self.clock = 1000
        self.attempts = hosted.GoalAttempts(self.journal, BODY, clock=lambda: self.clock)

    async def prior(self):
        a = command("goto arena")
        self.attempts.remember("travel:arena", a.request_id)
        self.journal.begin(BODY, a)
        send = travel.tracked_command(BODY, a)
        self.session.raw = echo(send, DENY)
        await self.body.act(send)
        row = dict(schemaVersion=1, requestId=travel.server_request_id(BODY, a), terminal=False,
                   status="unknown", reason="request_not_found")
        before = travel.project_travel(BODY, a, result(a, "stdout:\nMC_TRAVEL_REQUEST " + json.dumps(row)))
        self.journal.settle(BODY, before)
        self.session.lines.clear()
        self.clock += 60
        return a

    async def test_travel_once(self):
        a = await self.prior()
        self.assertIsNotNone(self.attempts.duplicate("travel:arena", 15))
        self.assertEqual(travel.reconcile_downed_travel(self.body.port, self.attempts),1)
        self.assertEqual(travel.reconcile_downed_travel(self.body.port, self.attempts),0)
        self.assertIsNone(self.attempts.duplicate("travel:arena", 15))
        self.assertEqual(self.journal.receipt(BODY, a.request_id).status,"rejected")
        self.assertFalse(self.session.lines)

    async def test_changed_fingerprint(self):
        a = await self.prior()
        with self.body.port.ledger.db as db:
            db.execute("UPDATE calls SET fingerprint='x' WHERE id=?", (a.request_id,))
        self.assertEqual(travel.reconcile_downed_travel(self.body.port, self.attempts),0)
        self.assertEqual(self.journal.receipt(BODY,a.request_id).status,"unknown")

    async def test_changed_goal(self):
        await self.prior()
        self.attempts.remember("travel:arena","another_trip")
        self.assertEqual(travel.reconcile_downed_travel(self.body.port,self.attempts),0)
        self.assertFalse(self.session.lines)

    async def test_scan_gate_across_categories(self):
        for i,(lines, seconds) in enumerate([((WAIT,),5),((MISS,),5),(FOUND,30),((REMAIN,),12)]):
            orig = command("cast prospect gold", "test_scan_"+str(i))
            self.attempts.remember(hosted.slot_goal(orig)[0],orig.request_id)
            self.journal.begin(BODY,orig)
            self.session.raw = echo(orig,lines)
            self.journal.settle(BODY,gameplay.gameplay_receipt(orig,await self.body.act(orig),BODY))
            goal = hosted.slot_goal(command("cast prospect all"))
            self.assertEqual(self.attempts.duplicate(*goal)[-1], seconds*1000)
            self.assertIsNone(self.attempts.duplicate(*hosted.slot_goal(command("cast selfheal"))))
            self.clock += seconds
            self.assertIsNone(self.attempts.duplicate(*goal))
