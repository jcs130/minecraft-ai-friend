import unittest

from test_direct_move import HostedPort
from agent_mc_harness.body.adventure import SURVEY
from workshop import VISIBLE_SURVEY
from agent_mc_harness.body.numen import PortResult
from agent_mc_harness.models import BodyAction, Scope
from ladder_survey import LADDER_SURVEY_LUA, ladder_result
from minecraft_skills import SkillsBody, bounded_goto_code


SAMPLE = "QD_LADDERS -175 67 326 minecraft:aincrad"


def transcript(*rows):
    return PortResult("completed", "ok · native reads\nstdout:\n" + "\n".join(rows))


def planar_sample():
    return transcript("GROUND 0 64 0 minecraft:overworld", *(["ROW " + ". " * 16 + "."] * 17), "SURVEY_END")


class LadderResultTest(unittest.TestCase):
    def test_extended_landing_sample_is_local_and_requires_observed_ends(self):
        row = "QD_LADDER -450 -17 -410 67 east 1 1 other_blocks 1 south south"

        def inspect(x, line):
            return ladder_result(transcript(f"QD_LADDERS {x} 67 -410 minecraft:overworld", line, "QD_LADDERS_END ok"))

        segment = inspect(-448, row).data["survey"]["ladders"]["segments"][0]
        self.assertTrue(segment["dry"])
        self.assertEqual(segment["rungCount"], 85)
        self.assertEqual(segment["bottomLanding"], [-450, -17, -409])
        self.assertEqual(segment["topLanding"], [-450, 67, -409])
        self.assertNotIn("approachFeet", segment)
        self.assertEqual(inspect(-447, row).status, "failed")
        for line in (row.replace("-17", "-31"), row.replace("east 1", "east 0"),
                     row.replace("blocks 1", "blocks 0"), row.replace("south", "middle")):
            self.assertEqual(inspect(-448, line).status, "failed")

    def test_realistic_continuous_stack_and_adjacent_approach(self):
        result = ladder_result(transcript(SAMPLE, "QD_LADDER -175 67 326 77 north 1 1 clear_supported",
                                          "QD_LADDERS_END ok"))
        sample = result.data["survey"]
        self.assertEqual(sample["dimension"], "minecraft:aincrad")
        self.assertEqual(sample["origin"], [-175, 67, 326])
        self.assertEqual(sample["ladders"]["state"], "found")
        self.assertEqual(sample["ladders"]["segments"], [{
            "bottomRung": [-175, 67, 326], "topRung": [-175, 77, 326], "rungCount": 11, "facing": "north",
            "bottomEndObserved": True, "topEndObserved": True, "approachState": "clear_supported",
            "approachFeet": [-175, 67, 325],
        }])

    def test_broken_stack_short_runs_do_not_claim_a_continuous_segment(self):
        # A slab splits the two short runs. Only the complete scan frame is emitted.
        empty = ladder_result(transcript(SAMPLE, "QD_LADDERS_END ok"))
        self.assertEqual(empty.data["survey"]["ladders"]["state"], "no_findings")
        self.assertEqual(empty.data["survey"]["ladders"]["segments"], [])
        short_row = ladder_result(transcript(SAMPLE, "QD_LADDER -166 69 325 71 east 1 1 unchecked",
                                             "QD_LADDERS_END ok"))
        self.assertEqual(short_row.data["survey"]["ladders"]["state"], "unavailable")

    def test_unknown_coverage_and_unsupported_approach_are_explicit(self):
        limited = ladder_result(transcript(SAMPLE, "QD_LADDERS_END limited"))
        self.assertEqual(limited.data["survey"]["ladders"]["state"], "incomplete")
        rows = (SAMPLE, "QD_LADDER -175 67 326 79 south 1 0 other_blocks", "QD_LADDERS_END limited")
        candidate = ladder_result(transcript(*rows)).data["survey"]["ladders"]["segments"][0]
        self.assertFalse(candidate["topEndObserved"])
        self.assertNotIn("approachFeet", candidate)

    def test_missing_bad_dimension_or_out_of_bounds_frames_are_unavailable(self):
        for rows in ((SAMPLE,), (SAMPLE, "QD_LADDERS_END dimension_changed"),
                     (SAMPLE, "QD_LADDER -175 67 326 80 north 1 1 clear_supported", "QD_LADDERS_END ok"),
                     ("QD_LADDERS -175 67 326 invalid_dimension", "QD_LADDERS_END ok")):
            with self.subTest(rows=rows):
                self.assertEqual(ladder_result(transcript(*rows)).status, "failed")


class SurveyPort(HostedPort):
    async def call(self, tool, args, request_id):
        self.writes.append((tool, args, request_id))
        if args["code"] == LADDER_SURVEY_LUA:
            return PortResult("accepted", "Read pending")
        return planar_sample()

    async def result(self, request_id):
        self.reads.append(request_id)
        return transcript(SAMPLE, "QD_LADDERS_END ok")


class LadderSurveyTest(unittest.IsolatedAsyncioTestCase):
    async def test_opt_in_and_original_id_readback_keep_default_planar_survey(self):
        port = SurveyPort()
        body = SkillsBody(port, scope=Scope(realm="qa", account="owner", agent="cortico", character="body"))
        body._set_state("ready")
        for request_id, args in (("survey_default", {}), ("survey_disabled", {"ladders": False})):
            original = BodyAction(verb="native", name=SURVEY, args=args, request_id=request_id)
            default = await body.act(original)
            self.assertEqual(port.writes[-1], ("lua", {"code": VISIBLE_SURVEY}, request_id))
            self.assertEqual(default.status, "completed")
            self.assertNotIn("ladders", default.data["survey"])

        original = BodyAction(verb="native", name=SURVEY, args={"ladders": True}, request_id="survey_ladders")
        self.assertEqual((await body.act(original)).status, "accepted")
        self.assertEqual(port.writes[-1], ("lua", {"code": LADDER_SURVEY_LUA}, original.request_id))
        reopened = SkillsBody(port, scope=body.scope)
        reopened.restore_request(original)
        receipt = await reopened.result(original.request_id)
        self.assertEqual(receipt.data["survey"]["ladders"]["state"], "no_findings")
        self.assertEqual(port.reads, [original.request_id])
        self.assertEqual(len(port.writes), 3)

    async def test_plain_and_ladder_pending_reads_keep_the_original_id(self):
        for ladders in (False, True):
            for status in ("accepted", "unknown"):
                with self.subTest(ladders=ladders, status=status):
                    port = SurveyPort()
                    code = LADDER_SURVEY_LUA if ladders else VISIBLE_SURVEY
                    initial = PortResult(status, "Query original read.", {"reason": "native_rpc_unconfirmed"})
                    late = transcript(SAMPLE, "QD_LADDERS_END ok") if ladders else planar_sample()

                    async def submit(tool, args, request_id):
                        port.writes.append((tool, args, request_id))
                        return initial

                    async def result(request_id):
                        port.reads.append(request_id)
                        return initial if len(port.reads) == 1 else late

                    port.call = submit
                    port.result = result
                    body = SkillsBody(port, scope=Scope(realm="qa", account="owner", agent="cortico", character="body"))
                    body._set_state("ready")
                    original = BodyAction(verb="native", name=SURVEY, args={"ladders": True} if ladders else {},
                                          request_id="survey_original")
                    receipt = await body.act(original)
                    self.assertEqual((receipt.status, receipt.terminal, receipt.request_id),
                                     (status, False, original.request_id))
                    self.assertEqual(await body.act(original), receipt)
                    self.assertEqual(await body.result(original.request_id), receipt)

                    reopened = SkillsBody(port, scope=body.scope)
                    reopened.restore_request(original)
                    final = await reopened.result(original.request_id)
                    self.assertEqual((final.status, final.request_id), ("completed", original.request_id))
                    survey = final.data["survey"]
                    if ladders:
                        self.assertEqual(survey["ladders"]["state"], "no_findings")
                    else:
                        self.assertEqual(survey["origin"], [0, 64, 0])
                        self.assertEqual(survey["at"], 0)
                    self.assertEqual(port.writes, [("lua", {"code": code}, original.request_id)])
                    self.assertEqual(port.reads, [original.request_id, original.request_id])


if __name__ == "__main__":
    # Pipe into VerticalRouteLuaTest.java with Numen LuaSandbox on the classpath.
    print(LADDER_SURVEY_LUA)
    for y, start in [(-17, 67), (67, -17)]:
        print("===NEXT===")
        print(bounded_goto_code({"x": -450, "y": y, "z": -409, "viaLadder": [-450, start, -410],
                                 "dimension": "minecraft:overworld", "walkOnly": True}))
    print("===NEXT===")
    print(bounded_goto_code({"x": -450, "y": 55, "z": -410}, direct=True))
    print("===NEXT===")
    print(bounded_goto_code({"x": -450, "y": 55, "z": -410, "radius": 1}))
