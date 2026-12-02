from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from agent_mc_harness.body.numen import PortResult
from agent_mc_harness.models import BodyAction, NativeAction, Scope
from minecraft_skills import DIRECT_WALK, SkillsBody, compile_step


class HostedPort:
    transport = "numen-hosted-mcp"
    dialect = "numen-hosted-0.1.5"

    def __init__(self):
        self.writes = []
        self.reads = []

    def catalog(self):
        return [NativeAction(name="lua", description="Execute native Lua")]

    async def start_walk(self, code, request_id, *, original_code=None):
        self.writes.append((code, request_id, original_code))
        return PortResult("accepted", "Walk admitted; query original ID.")

    async def result(self, request_id):
        self.reads.append(request_id)
        return PortResult("completed", "Original movement reached its destination.")


class DirectMoveTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.port = HostedPort()
        self.body = self.connected_body()

    def connected_body(self):
        body = SkillsBody(self.port, scope=Scope(realm="qa", account="owner", agent="cortico", character="body"))
        body._set_state("ready")
        return body

    async def test_direct_move_uses_only_fenced_walk_and_preserves_original_signature(self):
        action = BodyAction(verb="move", name=DIRECT_WALK, args={"x": -666.25, "y": 68, "z": 825},
                            request_id="direct_walk_qa")
        receipt = await self.body.act(action)
        self.assertEqual((receipt.request_id, receipt.status, receipt.terminal), (action.request_id, "accepted", False))
        (code, request_id, legacy_code), = self.port.writes
        self.assertEqual(request_id, action.request_id)
        self.assertEqual(legacy_code, "return numen_hosted.move.walk({x=-666.25,y=68,z=825})")
        self.assertIn("numen_hosted.move.walk_only(dest)", code)
        self.assertNotIn("numen_hosted.move.walk(dest)", code)
        self.assertIn("numen_hosted.scan.block(at)", code)
        self.assertIn("^minecraft:[a-z_]+_button$", code)
        self.assertIn("support.is_air==true", code)
        self.assertIn("math.abs(here.y-dest.y)>24", code)
        self.body.restore_request(action)
        self.assertEqual((await self.body.result(action.request_id)).status, "completed")
        self.assertEqual((await self.body.act(action)).status, "completed")
        self.assertEqual(self.port.reads, [action.request_id])
        self.assertEqual(len(self.port.writes), 1)

    async def test_legacy_pending_move_is_read_by_id_on_new_body(self):
        original = BodyAction(verb="move", args={"x": 5, "y": 80, "z": 7}, request_id="legacy_move_qa")
        reopened = self.connected_body()
        reopened.restore_request(original)
        result = await reopened.result(original.request_id)
        self.assertEqual((result.request_id, result.status), (original.request_id, "completed"))
        self.assertEqual(self.port.reads, [original.request_id])
        self.assertEqual(self.port.writes, [])

    async def test_direct_boundary_and_existing_skill_options(self):
        outside = BodyAction(verb="move", name=DIRECT_WALK, args={"x": 30_000_001, "y": 68, "z": 825},
                             request_id="invalid_direct")
        self.assertEqual((await self.body.act(outside)).status, "rejected")
        self.assertEqual(self.port.writes, [])
        explicit = compile_step({"skill": "goto", "at": [5, 80, 7], "radius": 2, "walkOnly": True}, "bounded_skill")
        await self.body.act(explicit)
        self.assertIn("numen_hosted.move.walk_only(dest, 2)", self.port.writes[0][0])
        self.assertNotIn("scan.block", self.port.writes[0][0])
        ordinary = compile_step({"skill": "goto", "at": [5, 80, 7]}, "ordinary_skill")
        await self.body.act(ordinary)
        self.assertIn("numen_hosted.move.walk(dest)", self.port.writes[1][0])
