import unittest
import sys
from types import SimpleNamespace as Obj
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from autonomy import idle_owned_body


class RecoveryGateTest(unittest.TestCase):
    def gate(self, owns=True, actions=False, busy=False, state=None, receipt=None):
        skills = Obj(busy=busy, state=lambda: state or {"status": "idle"})
        def execute(query, args):
            self.assertIn("WHERE body=?", query)
            self.assertEqual(args, ("one",))
            return Obj(fetchone=lambda: ("rid",))
        journal = Obj(db=Obj(execute=execute), receipt=lambda body, rid: receipt)
        return idle_owned_body(lambda: owns, actions, skills, journal, "one")

    def test_idle_confirmed(self):
        self.assertTrue(self.gate(receipt=Obj(status="completed", terminal=True)))

    def test_no_hint_when_not_owner_or_body_busy(self):
        for opts in [dict(owns=False), dict(actions=True), dict(busy=True)]:
            self.assertFalse(self.gate(**opts, receipt=Obj(status="completed", terminal=True)))

    def test_unresolved(self):
        self.assertFalse(self.gate())
        for phase in ("accepted", "unknown", "pending"):
            self.assertFalse(self.gate(receipt=Obj(status=phase, terminal=False)))
            self.assertFalse(self.gate(state={"status":phase, "terminal":False},
                                       receipt=Obj(status="completed", terminal=True)))
