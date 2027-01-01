"""Native LookAround samples and meal receipts. No player or server access."""
from types import SimpleNamespace
import unittest

from test_direct_move import PortResult
import hosted
from workshop import read_survey


def room(*, perimeter="#", fault=None, size=(3, 2), end="", bench=False):
    rows = [["."]*17 for _ in range(17)]
    w, h = size
    for x in range(6, 8+w):
        rows[6][x] = rows[7+h][x] = perimeter
    for z in range(6, 8+h):
        rows[z][6] = rows[z][7+w] = perimeter
    rows[8][8] = "@"
    if fault:
        x, z, symbol = fault
        rows[z][x] = symbol
    tail = ["QD_BENCH_END -8 63 10 minecraft:overworld 0"] if bench else []
    return PortResult("completed", "\n".join(["ok", "stdout:", "GROUND -8 63 10 minecraft:overworld",
                      *["ROW " + " ".join(r) for r in rows], "SURVEY_END", *tail]) + end)


class BoundedFloor(unittest.TestCase):
    def test_small_floor_keeps_true_five_local_options(self):
        for sym in "#T":
            result = read_survey(room(perimeter=sym), recovered=False)
            survey = result.data["survey"]
            self.assertEqual(survey["localMobility"], {"kind": "bounded_floor", "walkableCells": 6,
                                                       "min": [-9,63,9], "max": [-7,63,10]})
            self.assertEqual(len(survey["walkTo"]), 5)
            self.assertTrue(result.text.startswith("同层连通地面仅6格"))
            self.assertEqual(result.status, "completed")

    def test_not_a_wall(self):
        for sym in ".,^v~!x?":
            self.assertNotIn("localMobility", read_survey(room(fault=(7,6,sym)), recovered=False).data["survey"])

    def test_unknown_center_corruption_or_duplicate(self):
        for source in (room(fault=(8,8,".")), room(fault=(12,9,"@")), room(fault=(8,6,"#T")),
                       room(fault=(8,6,"W")), room(end="\nSURVEY_END"), room(end="\nGROUND 5 63 6 test:world")):
            self.assertNotIn("localMobility", read_survey(source, recovered=False).data["survey"])

    def test_no_inference_on_recovered_or_unverified(self):
        self.assertNotIn("localMobility", read_survey(room(), recovered=True).data["survey"])
        for status in ("failed", "unknown", "rejected"):
            self.assertNotIn("survey", read_survey(PortResult(status, room().text), recovered=False).data or {})

    def test_larger_area_and_corridor(self):
        for size in ((4,2), (4,5), (2,5)):
            self.assertNotIn("localMobility", read_survey(room(size=size), recovered=False).data["survey"])

    def test_workshop_coexists_without_overwriting_warning(self):
        result = read_survey(room(bench=True), recovered=False)
        self.assertIn("localMobility", result.data["survey"])
        self.assertEqual(result.data["survey"]["visibleWorkbenches"], [])
        self.assertIn("工作台", result.text)
        self.assertIn("别挖墙", result.text)


class MealAdvice(unittest.TestCase):
    def setUp(self):
        self.a = SimpleNamespace(request_id="test_1", verb="native", name="nourish", args={})
        self.r = dict(request_id=self.a.request_id, verb="native", status="failed", terminal=True,
                      retry_allowed=False, text="already_fed", data=dict(id="test_1", effectsApplied=False))

    def test_no_op_keeps_original_and_distinguishes_shortage(self):
        for reason, match in (("already_fed", "高于14"), ("no_ordinary_food", "补给")):
            view = {**self.r, "text": reason}
            out = hosted.meal_advice(self.a, view)
            self.assertIn(match, out.pop("nextCheck"))
            self.assertEqual(out.pop("reason"), reason)
            self.assertEqual(view, out)

    def test_ambiguous_or_unrelated_never_diagnosed(self):
        for key, value in (("terminal", False), ("verb","chat"), ("status","unknown"), ("text","error"),
                           ("retry_allowed",True), ("request_id","test_2"), ("data",{}),
                           ("data",dict(id="test_2", effectsApplied=False)), ("data",dict(id="test_1", effectsApplied=0))):
            view = {**self.r, key:value}
            self.assertIs(hosted.meal_advice(self.a, view), view)
        self.a.name = "survey"
        self.assertIs(hosted.meal_advice(self.a, self.r), self.r)
