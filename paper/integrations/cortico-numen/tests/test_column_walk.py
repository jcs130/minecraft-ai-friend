"""Horizontal reference points use the original body action and hosted walk."""
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
from agent_mc_harness.models import BodyAction, Scope
from hosted import column_receipt
from minecraft_skills import DIRECT_WALK, SkillsBody, bounded_goto_code
from test_direct_move import HostedPort


POINT = dict(x=-441, z=-393, column=True, dimension="minecraft:overworld")


class ColumnWalkTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.port = HostedPort()
        self.scope = Scope(realm="qa", account="owner", agent="cortico", character="body")
        self.body = self.connect()
        self.action = BodyAction(verb="move", name=DIRECT_WALK, args=POINT, request_id="column_walk_qa")

    def connect(self):
        body = SkillsBody(self.port, scope=self.scope)
        body._set_state("ready")
        return body

    async def test_column_fingerprint_and_original_result_survive_reconnect(self):
        first = await self.body.act(self.action)
        self.assertFalse(first.terminal)
        self.assertEqual(first.status, "accepted")
        self.assertEqual(first, await self.body.act(self.action))
        code, request_id, legacy = self.port.writes[0]
        self.assertIsNone(legacy)  # The complete Lua program is the hosted fingerprint.
        self.assertEqual(request_id, self.action.request_id)
        self.assertIn("dest={x=-441,z=-393}", code)
        self.assertNotIn("dest.y", code)
        self.assertNotIn("pos.y", code)
        self.assertIn("me.dimension~='minecraft:overworld'", code)
        self.assertIn("move.walk_only(dest, 2)", code)
        self.assertNotIn("move.walk(", code)
        for args in (dict(POINT, x=-440), dict(POINT, dimension="minecraft:aincrad"), dict(x=-441,y=67,z=-393)):
            r = await self.body.act(self.action.model_copy(update={"args": args}))
            self.assertIn("request_id_conflict", r.text)
            self.assertNotEqual(code, bounded_goto_code(args, direct=True))
        reopened = self.connect()
        reopened.restore_request(self.action)
        result = await reopened.result(request_id)
        self.assertEqual((result.status, result.terminal), ("completed", True))
        self.assertEqual(self.port.reads, [request_id])
        self.assertEqual(len(self.port.writes), 1)

    async def test_invalid_column_cannot_submit_or_fall_back_to_xyz(self):
        malformed = [dict(POINT, **extra) for extra in (
            {"x":True}, {"z":-1.5}, {"column":1}, {"column":False}, {"x":30_000_001}, {"z":-30_000_001},
            {"y":0}, {"radius":3}, {"walkOnly":False}, {"viaLadder":[0,0,0]}, {"dimension":None},
            {"dimension":"wrong"}, {"dimension":"x:y';print('bad')"}, {"dimension":"minecraft:overworld\n"},
            {"dimension":"m:"+"z"*127})]
        malformed.extend({k:v for k,v in POINT.items() if k!=drop} for drop in POINT)
        for i,args in enumerate(malformed):
            with self.subTest(args=args):
                r = await self.body.act(self.action.model_copy(update={"args":args,"request_id":f"invalid_col_{i}"}))
                self.assertEqual((r.status, r.terminal), ("rejected", True))
        with self.assertRaises(ValueError):
            bounded_goto_code(POINT)
        with self.assertRaises(ValueError):
            bounded_goto_code(POINT, direct=True, legacy=True)
        self.assertEqual(self.port.writes, [])

    def test_view_never_grants_quest_credit(self):
        for status in ("accepted","unknown","rejected","failed","completed"):
            raw = {"request_id":self.action.request_id, "status":status,
                   "terminal":status not in ("accepted","unknown"), "retry_allowed":False}
            view = column_receipt(self.action, raw)
            self.assertEqual({k:view[k] for k in raw}, raw)
            self.assertEqual(view["columnTarget"], dict(POINT, radius=2))
            self.assertEqual(view["evidenceScope"], "horizontal_approach_only")
            self.assertNotIn("goalCompleted", view)

    def test_desktop_tool_advertises_both_forms(self):
        manifest = json.loads((ROOT / "describe.json").read_text(encoding="utf8"))
        params = next(t["parameters"] for t in manifest["tools"] if t["name"]=="numen_move")
        self.assertEqual(set(params["properties"]), {"x","y","z","column","dimension"})
        self.assertEqual(set(params["required"]), {"x","z"})
        self.assertEqual(params["properties"]["column"]["enum"], [True])
        self.assertIn("column:true", manifest["prompts"][0]["content"])


if __name__ == "__main__":
    print(bounded_goto_code(POINT, direct=True))
