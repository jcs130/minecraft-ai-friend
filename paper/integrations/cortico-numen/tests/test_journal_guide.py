"""One action, one receipt. Old native records never become new server calls."""
import json
from pathlib import Path
import sys
from unittest import TestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from test_field_kit import BODY, command, echo, result, History as _Setup
import gameplay
from journal_guide import project
from team_travel import structured_command
from goal_attempts import command_goal


RUN = "9a32a20e-0104-4f00-b03e-0efeda312345"
CMD = "journal submit contract:camp:" + RUN + ":stage_2"
ITEM = dict(sourceSystem="contract", itemId="contract:camp", stage=2, stages=2,
            journalState="in_progress", progress=0, target=1, remaining=1,
            submitCommand="/mycli " + CMD, journalSubmitCommand="/mycli " + CMD)
JOURNAL = dict(type="journal", readOnly=True, storageUncertain=False, scope="self", subjectUuid=BODY,
               counts={"sourcesPending": 0}, items=[ITEM])
DENY = dict(kind="error", scope="self", playerUuid=BODY, readOnly=True, errorCode="TASK_NOT_SUBMITTABLE",
            retryable=False, observedAt=1800000000011)
BOUNDS = dict(world="world", min=[-576.5,25,-196.5], max=[-556.5,31,-176.5])
STEP = dict(kind="reach_room", world="world", bounds=BOUNDS)
SITE = dict(id="crypt", activityType="site_dungeon", commandRoot="/mycli dungeon", stage=2, stages=3,
            phase="moving", run=RUN, participantRun=RUN, participant=True, active=True, paused=False, fault="",
            downed=False, retrying=False, target=[-567,28,-187], checkpoint=[-598,33,-192], insideCombatArea=False,
            nextStep=STEP, combatBounds=BOUNDS, recipient="Test")


def sample(act, tag, row, *, extra=(), source=None):
    text = echo(source or structured_command(act), [*extra, tag + " " + json.dumps({"schemaVersion":1, **row})])
    return result(act, text[:4000]).model_copy(update={"data": dict(
        id=act.request_id, state="partial", message=json.dumps(dict(message=text,success=True)))})


def display(act, rec):
    view = rec.model_dump(mode="json")
    clipped = gameplay.command_display(act, view, BODY)
    return project(act, view, clipped, BODY, "Test", "test")


def guide(cmd="dungeon status", **kw):
    act = command(cmd)
    return display(act, sample(act, "MC_SITE_DUNGEON_STATE", {**SITE, **kw}, extra=("MC_TRIAL_RESCUE_STATE {}",)))


def summary(**kw):
    act = command("journal mine --json")
    value = display(act, sample(act,"MC_JOURNAL",{**JOURNAL, **kw}))
    return json.loads(value["text"][11:])["items"][0]


class PrivatePreview(TestCase):
    def test_richer_read_only(self):
        for line in ("dungeon status", "dungeon status crypt"):
            self.assertEqual(structured_command(command(line)), command(line+" --json"))
            self.assertEqual(structured_command(command(line+" --json")), command(line+" --json"))
        for line in ("dungeon leave", "dungeon status x --help", "dungeon exit crypt",
                     "dungeon status;op self", "dungeon status crypt extra", "dungeon start crypt", "journal submit x"):
            a = command(line)
            self.assertIs(structured_command(a), a)

    def test_route_from_long_private_message(self):
        for cmd in ("dungeon status","dungeon status crypt","dungeon status crypt --json"):
            packet = guide(cmd, extraData="x"*4510)
            shown = packet["routeGuide"]
            self.assertEqual((shown["room"], shown["roomCenter"]), (2, SITE["target"]))
            self.assertEqual(shown["bounds"], BOUNDS)
            self.assertNotIn("worldKey", shown)
            self.assertNotIn("waypoint", shown)
            self.assertEqual(next(iter(packet)), "routeGuide")
        self.assertEqual(guide(nextStep={**STEP, "runId":RUN, "waypoint":[0,3,-2]})["routeGuide"]["waypoint"],[0,3,-2])

    def test_never_guide_foreign_stale_or_paused_run(self):
        for key, bad in dict(schemaVersion=True, id="somewhere", commandRoot="dungeon", participantRun="x",
                runId="stale", recipient="Other", participant=False, active=False, paused=True, fault="storage",
                downed=True, retrying=True, phase="ended", insideCombatArea=True, stage=True, stages=1,
                nextStep={**STEP, "world":"elsewhere"}, target=SITE["checkpoint"], combatBounds={},
                run=None).items():
            self.assertNotIn("routeGuide", guide("dungeon status crypt", **{key:bad}), key)
        for step in ({**STEP, "kind":"await_rescue"}, {**STEP, "waypoint": [1]}, {**STEP, "runId":"wrong"}):
            self.assertNotIn("routeGuide", guide(nextStep=step))

    def test_already_in_room_only_from_an_exact_native_wait(self):
        row = dict(insideCombatArea=True, attempt=0, timeLimitSeconds=1800, remainingSeconds=1750,
                   remainingMobs=0, storageRecovery="none", rescueActive=True, nextStep=dict(kind="await_room"))
        out = guide("dungeon status crypt", **row, extraData="x"*4510)
        self.assertNotIn("routeGuide", out)
        self.assertEqual(next(iter(out)), "roomWait")
        wait = out["roomWait"]
        self.assertEqual(wait["remainingAtSample"], 1750)
        self.assertEqual(wait["kind"], "await_room")
        self.assertNotIn("checkAfter", wait)
        self.assertNotIn("boss", wait["hint"])
        self.assertFalse(set(wait) & {"nextCommand","claimed","target","worldKey","roomCenter","participant"})
        for key,bad in dict(participant=False, downed=True, active=False, insideCombatArea=False, phase="fighting",
                            id="elsewhere", runId="other", recipient="other", participantRun="old", retrying=True,
                            fault="saving", remainingSeconds=0, timeLimitSeconds=500, remainingMobs=1, attempt=True,
                            storageRecovery="pending", rescueActive=1, target=[2000,1,2],
                            combatBounds={}, paused=True, schemaVersion=True).items():
            self.assertNotIn("roomWait", guide("dungeon status crypt", **{**row,key:bad}),key)
        for bad in ({"kind":"await_room","runId":"stale"}, {"kind":"await_room","world":"other"},
                    {"kind":"await_room","bounds":{}}, {"kind":"await_rescue"}, {"kind":"room_objective"},
                    {"kind":"boss_room_blocked"}, {"kind":"enemy_capacity","checkAfter":True,"runId":RUN}):
            self.assertNotIn("roomWait", guide(**{**row,"nextStep":bad}))

    def test_explicit_wait_causes_never_inferred_from_a_locked_boss_room(self):
        row = dict(insideCombatArea=True, stage=3, attempt=1, timeLimitSeconds=1800, remainingSeconds=140,
                   remainingMobs=0, storageRecovery="none", rescueActive=False, bossRoomLocked=True)
        at = 1800000000000
        for kind in ("boss_room_blocked","enemy_capacity"):
            step = dict(kind=kind,runId=RUN,checkAfter=at)
            wait = guide(**row,nextStep=step)["roomWait"]
            self.assertEqual((wait["kind"],wait["runId"],wait["checkAfter"]),(kind,RUN,at))
            for k,v in (("checkAfter","1800000000000"), ("runId", "other"), ("checkAfter", None)):
                self.assertNotIn("roomWait",guide(**row,nextStep={**step,k:v}))
        wait = guide(**row,nextStep=dict(kind="await_room"))["roomWait"]
        self.assertNotIn("场外",wait["hint"])
        self.assertNotIn("roomWait",guide(**{**row,"stage":2},
                                        nextStep=dict(kind="boss_room_blocked",runId=RUN,checkAfter=at)))

    def test_readiness_is_not_stage_number(self):
        view = summary(items=[{**ITEM, "nextCommand":"/mycli "+CMD}])
        self.assertFalse(view["canSubmit"])
        self.assertNotIn("submitCommand",view)
        self.assertNotIn("journalSubmitCommand",view)
        self.assertEqual(view["nextCommand"], "/mycli journal mine --json")
        for state in ("ready_to_turn_in","ready_to_claim"):
            done = {**ITEM, "progress":1,"remaining":0,"journalState":state}
            self.assertEqual(summary(items=[done]),done)
            for kw in ({"storageUncertain":True},{"counts":{"sourcesPending":1}},
                       {"items":[{**done,"canSubmit":False}]},{"items":[{**done,"requiresVerification":True}]}):
                self.assertNotIn("submitCommand",summary(**{"items":[done], **kw}))
        self.assertEqual(summary(subjectUuid="other"),ITEM)

    def test_domain_refusal_only_for_exact_receipt(self):
        a = command(CMD)
        rec = sample(a, "MC_QUERY_ERROR", DENY)
        denied = gameplay.gameplay_receipt(a, rec, BODY)
        self.assertEqual(denied.status,"rejected")
        self.assertIs(denied.data["effectsApplied"], False)
        self.assertTrue(denied.terminal)
        self.assertIn("TASK_NOT_SUBMITTABLE",rec.text)
        for other in ({"playerUuid":"other"},{"scope":"other"},{"readOnly":False},{"retryable":True},
                      {"kind":"ok"},{"observedAt":True},{"errorCode":"unknown"}):
            v = sample(a,"MC_QUERY_ERROR",{**DENY,**other})
            self.assertEqual(gameplay.gameplay_receipt(a,v,BODY),v)
        for v in (sample(a, "MC_QUERY_ERROR", DENY, extra=("MC_QUERY_ERROR {}",)),
                  sample(a, "MC_QUERY_ERROR", DENY, source=command(CMD[:-1]+"1")),
                  rec.model_copy(update={"request_id":"elsewhere"}), rec.model_copy(update={"text":rec.text+"x"}),
                  rec.model_copy(update={"status":"unknown","terminal":False}),
                  rec.model_copy(update={"data":{**rec.data, "id":"another_request"}})):
            self.assertEqual(gameplay.gameplay_receipt(a,v,BODY),v)


from unittest import IsolatedAsyncioTestCase


class Guard(IsolatedAsyncioTestCase):
    asyncSetUp = _Setup.asyncSetUp

    async def test_recognised_refusal_is_scoped_and_bounded(self):
        a = command(CMD)
        self.journal.begin(BODY,a)
        goal = command_goal(a.args["line"])
        self.attempts.remember(goal[0],a.request_id)
        self.assertEqual(self.attempts.duplicate(*goal)[2],"same_goal_has_unconfirmed_outcome")
        self.journal.settle(BODY,gameplay.gameplay_receipt(a,sample(a,"MC_QUERY_ERROR",DENY),BODY))
        self.assertEqual(self.attempts.duplicate(*goal)[-1],60000)
        for alt in (CMD[:-1]+"1",CMD.replace("9a32","9432")):
            self.assertIsNone(self.attempts.duplicate(*command_goal("/mycli "+alt)))
        self.clock += 60
        self.assertIsNone(self.attempts.duplicate(*goal))
        self.assertFalse(self.session.lines)


del _Setup
