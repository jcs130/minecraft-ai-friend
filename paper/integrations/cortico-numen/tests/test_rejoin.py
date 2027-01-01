"""Dungeon rejoin on a real hosted adapter with local RPC and SQLite."""
from contextlib import nullcontext
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from test_dialogue_evidence import BODY, OWNER
from test_fenced_walk import Session
import hosted
from autonomy import idle_owned_body
from rejoin import ReturnCheck, pending_return

RUN = "18c9cb34-12ca-4455-8540-7cc58c8af2fa"
SITE = "illager_camp"
ORIGINAL = "original_rejoin_01"
LINE = f"/mycli dungeon rejoin {SITE} {RUN} --json"
QUERY = f"/mycli dungeon status {SITE} --json"
BASE = dict(schemaVersion=1, id=SITE, commandRoot="/mycli dungeon", recipient="Test",
            activityType="site_dungeon")
PENDING = dict(BASE, action="rejoin", reason="loading", status="pending", changed=False, success=False,
               runId=RUN, run=RUN, nextCommand=QUERY)


def closed(last):
    return dict(BASE, participant=False, lifecycle="ended", participantRun="", active=False,
                outcomeKnown=True, rescueActive=False, phase="ended", endReason=last["reason"],
                endedAt=last["endedAt"], lastOutcome=last)


class RejoinSession(Session):
    def __init__(self):
        super().__init__()
        self.lines = []
        self.raw = None
        self.mutate = None
        self.message = PENDING

    async def call_tool(self, tool, args):
        if args["op"] != "call":
            return await super().call_tool(tool, args)
        code = args["args"]["code"]
        line, _ = json.JSONDecoder().raw_decode(code.split(".mc.run(", 1)[1])
        self.lines.append(line)
        marker = "MC_SITE_DUNGEON_STATE" if " status " in line else "MC_SITE_DUNGEON_RESULT"
        text = self.raw or ("stdout:\n" + marker + " " + json.dumps(self.message))
        value = dict(id=args["id"], state="completed", message=json.dumps(dict(success=True, message=text)))
        if self.mutate:
            self.mutate()
        return SimpleNamespace(isError=False, structuredContent=value)


def idle(journal, actor, check, skills=None, **kwargs):
    proof = check.released()
    return idle_owned_body(lambda: True, set(),
            skills or SimpleNamespace(busy=False, state=lambda: {"status": "idle"}),
            journal, actor, verified_return=proof and proof["requestId"], **kwargs)


class ReturnRecovery(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        file = Path(tmp.name) / "seat.json"
        file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=tmp.name)))
        _, self.journal, self.body = hosted.load_body(file)
        self.addCleanup(self.journal.close)
        self.port = self.body.port
        self.session = self.port.session = RejoinSession()
        self.addAsyncCleanup(self.body.destroy)
        await self.body.spawn()
        self.fence = self.port.task_connection
        self.action = hosted.BodyAction(verb="command", request_id=ORIGINAL, args={"line": LINE})
        self.goal = hosted.slot_goal(self.action)
        self.attempts = hosted.GoalAttempts(self.journal, BODY, clock=lambda: time.time()-60)
        self.attempts.remember(self.goal[0], ORIGINAL)
        self.journal.begin(BODY, self.action)
        self.initial = hosted.gameplay_receipt(self.action, await self.body.act(self.action), BODY)
        self.assertEqual(self.initial.status, "accepted", self.initial.text[:250])
        self.journal.settle(BODY, self.initial)
        self.last = dict(run=RUN, id=SITE, endedAt=int(time.time()*1000)-1000, lifecycle="ended",
                         reason="return_grace_expired", participant=False, active=False, rescueActive=False)
        self.check = ReturnCheck(self.body, self.attempts)
        self.session.message = closed(self.last)
        self.session.lines.clear()

    async def refresh(self):
        await self.check.check(lambda: True, nullcontext)

    def fighting(self):
        return dict(BASE, run=RUN, runId=RUN, participantRun=RUN, participant=True, lifecycle="active",
                    active=True, phase="fighting", paused=False, insideCombatArea=True, downed=False,
                    retrying=False, fault="", storageRecovery="none", rescueActive=True)

    async def test_real_same_run_combat_can_continue_not_a_second_rejoin(self):
        self.session.message = self.fighting()
        await self.refresh()
        self.assertTrue(idle(self.journal, BODY, self.check))
        proof = self.check.released()
        self.assertEqual(proof["state"], "participation_observed")
        self.assertEqual(proof["effects"], "unknown")
        self.assertGreater(proof["observedAt"], 0)
        self.assertEqual(self.journal.receipt(BODY, ORIGINAL), self.initial)
        self.assertEqual(self.attempts.duplicate(*self.goal)[0], ORIGINAL)
        self.journal.begin(BODY, hosted.BodyAction(verb="inventory", request_id="new_step"))
        self.assertIsNone(self.check.released())
        self.assertFalse(idle(self.journal, BODY, self.check))

    async def test_not_fighting_means_no_occupancy_release(self):
        from rejoin import session_proof
        ticket = self.check.waiting()
        for k, v in dict(active=False, participant=False, participantRun="stale", runId="other", run="other",
                         lifecycle="paused", phase="moving", paused=True, insideCombatArea=False, downed=True,
                         retrying=True, fault="changing", storageRecovery="required", recipient="Other",
                         commandRoot="/other", id="other", endedAt=123, endReason="left").items():
            msg = self.fighting()
            msg[k] = v
            self.assertIsNone(session_proof(ticket, "stdout:\nMC_SITE_DUNGEON_STATE " + json.dumps(msg)), k)

    async def test_ended_run_releases_occupancy_only(self):
        self.assertFalse(idle(self.journal, BODY, self.check))
        original = self.port.ledger.get(ORIGINAL, self.fence)
        await self.refresh()
        await self.refresh()
        self.assertEqual(self.session.lines, [QUERY])
        proof = self.check.released()
        self.assertTrue(proof)
        self.assertEqual(proof["effects"], "unknown")
        self.assertEqual(proof["runId"], RUN)
        self.assertTrue(idle(self.journal, BODY, self.check))
        self.assertEqual(self.journal.receipt(BODY, ORIGINAL), self.initial)
        self.assertEqual(self.port.ledger.get(ORIGINAL, self.fence), original)
        for line in (LINE, LINE.upper(), LINE[1:-7], LINE.replace(" --json", "")):
            goal = hosted.slot_goal(self.action.model_copy(update={"args":{"line": line}}))
            self.assertEqual(self.attempts.duplicate(*goal)[0], ORIGINAL)

    async def test_native_busy_or_lost_lease_no_read(self):
        self.session.extra_facts = {"workPending": True}
        await self.refresh()
        self.session.extra_facts.clear()
        await self.check.check(lambda: False, nullcontext)
        self.assertFalse(self.session.lines)
        self.assertIsNone(self.check.released())

    async def test_wrong_original_fingerprint_no_read(self):
        self.port.ledger.db.execute("UPDATE calls SET fingerprint='wrong' WHERE id=?", (ORIGINAL,))
        await self.refresh()
        self.assertFalse(self.session.lines)
        self.assertIsNone(self.check.released())

    async def test_wrong_original_recipient_no_read(self):
        self.port.cfg["name"] = "Other"
        await self.refresh()
        self.assertFalse(self.session.lines)

    async def test_different_original_lock_no_read(self):
        self.attempts.remember(self.goal[0], "another_request")
        self.assertIsNone(pending_return(self.port, self.attempts))
        await self.refresh()
        self.assertFalse(self.session.lines)

    async def test_pending_foreign_ambiguous_or_old_outcome_not_a_release(self):
        for diff in (dict(recipient="Someone"), dict(participant=True), dict(active=True), dict(phase="idle"),
                     dict(outcomeKnown=False), dict(lifecycle="paused"), dict(id="other"), dict(schemaVersion=True),
                     dict(participantRun=RUN), dict(rescueActive=True), dict(endReason="different"),
                     dict(lastOutcome=dict(self.last, run="other")), dict(lastOutcome=dict(self.last, id="other")),
                     dict(lastOutcome=dict(self.last, active=True)), dict(endedAt=self.last["endedAt"]-1),
                     dict(endedAt=8, lastOutcome=dict(self.last, endedAt=8))):
            with self.subTest(changed=list(diff)):
                self.check = ReturnCheck(self.body, self.attempts)
                self.session.message = closed(self.last) | diff
                await self.refresh()
                await self.refresh()
                self.assertFalse(idle(self.journal, BODY, self.check))
                self.assertIsNone(self.check.released())
                self.assertEqual(self.session.lines, [QUERY])
                self.session.lines.clear()

    async def test_original_or_head_changed_during_read(self):
        self.session.mutate = lambda: self.journal.begin(BODY, hosted.BodyAction(
            verb="inventory", request_id="another_step"))
        await self.refresh()
        self.assertEqual(self.session.lines, [QUERY])
        self.assertIsNone(self.check.released())

    async def test_full_native_transcript_not_display_clip(self):
        self.session.raw = "stdout:\n" + ("x" * 3650) + "\nMC_SITE_DUNGEON_STATE " + json.dumps(closed(self.last))
        await self.refresh()
        self.assertTrue(self.check.released())

    async def test_multiple_or_untrusted_rows_not_a_release(self):
        line = "MC_SITE_DUNGEON_STATE " + json.dumps(closed(self.last))
        for raw in (line, "stdout:\n\nstderr:\n"+line, "stdout:\n"+line+"\n"+line):
            self.check = ReturnCheck(self.body, self.attempts)
            self.session.raw = raw
            await self.refresh()
            self.assertIsNone(self.check.released())

    async def test_proof_not_shared_with_next_lease_or_action(self):
        await self.refresh()
        self.assertTrue(self.check.released())
        self.port.task_connection = "unrelated"
        try:
            self.assertIsNone(self.check.released())
        finally:
            self.port.task_connection = self.fence
        self.journal.begin(BODY, hosted.BodyAction(verb="inventory", request_id="following_work"))
        self.assertIsNone(self.check.released())
        self.assertFalse(idle(self.journal, BODY, self.check))
