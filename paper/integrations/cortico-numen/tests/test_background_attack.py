"""A background task is independent of the Lua postlude. Only the original named goal may finish."""
import hashlib
import json
import sqlite3
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from test_fenced_walk import Session, BODY, OWNER
from agent_mc_harness.body.numen import PortResult
import hosted
from extended_skills import DEFEATED_ONE
from goal_attempts import sequence_goal
from meal_read import reconcile_finished_attack
from minecraft_skills import SEQUENCE, compile_step
from toolkit import program

STEP = {"skill":"attack", "target":"minecraft:husk"}
PARENT = "test_background_fight"
RID = "csk_" + hashlib.sha256(f"{PARENT}:1".encode()).hexdigest()[:36]


class BackgroundFight(IsolatedAsyncioTestCase):
    async def attach(self):
        _, self.journal, self.body = hosted.load_body(self.file)
        self.addCleanup(self.journal.close)
        self.session = Session()
        self.port = self.body.port
        self.port.session = self.session
        await self.body.spawn()
        self.addAsyncCleanup(self.port.close)
        self.skills = hosted.SkillSequence(self.body,self.journal,BODY,SimpleNamespace(state=lambda:"ready"),
                                           nullcontext,lambda _:None)

    async def asyncSetUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.file = Path(tmp.name) / "role.json"
        self.file.write_text(json.dumps(dict(endpoint="http://127.0.0.1:1/mcp", bodyId=BODY, ownerId=OWNER,
            name="Test", tokenFile="unused", serverId="test", journalDirectory=tmp.name)))
        await self.attach()
        self.child = compile_step(STEP,RID)
        self.parent = hosted.BodyAction(verb="native",request_id=PARENT,name=SEQUENCE,args={"steps":[STEP]})
        self.journal.begin(BODY,self.parent)
        self.journal.begin(BODY,self.child)
        self.skills.attempts.remember(sequence_goal([STEP]),PARENT)
        code = program("inventory_actions",self.child.args["arguments"])
        signature = hashlib.sha256(json.dumps(["lua", {"code":code}], sort_keys=True).encode()).hexdigest()
        self.db = self.port.ledger.db
        self.port.ledger.begin(RID,signature,self.port.task_connection)
        tool = "numen_hosted.fight.attack"
        self.port.ledger.save(RID,"accepted","The script stopped at line 99 ("+tool+"); t305 keeps running.","t305")
        self.assertTrue(self.port.ledger.finish(self.port.task_connection,"t305","done",DEFEATED_ONE,
                                              tool=tool,eligible={RID}))
        self.raw = PortResult(**self.port.ledger.get(RID,self.port.task_connection))
        self.session.ops.clear()

    async def stopped(self):
        rec = self.body.receipt(RID,"native","unknown","Native outcome unverified.",execution_id="t305",
                                data=self.raw.data)
        self.journal.settle(BODY,rec)
        detail = dict(skill="attack",request_id=RID,status="unknown",text=rec.text,effect=rec.data)
        self.journal.settle(BODY,self.body.receipt(PARENT,SEQUENCE,"unknown",
            data=dict(steps_completed=0,outcomes=[detail],reason="step_not_verified")))
        self.journal.begin(BODY, hosted.BodyAction(verb="stop",request_id="stop_combat"))
        end = await self.port.halt("stop_combat")
        self.journal.settle(BODY,self.body.receipt("stop_combat","stop",end.status,data=end.data))
        await self.port.close()
        self.journal.close()
        await self.attach()
        self.db = self.port.ledger.db
        self.session.ops.clear()
        return rec

    def check_live(self, expected, *, raw=None, child=None):
        act = child or self.child
        result = self.body.skill_receipt(act, raw or self.raw, act.request_id, recovered=True)
        self.assertEqual(result.status,expected)
        return result

    async def test_current_bound_background_terminal_counts_exactly_once(self):
        before = list(self.session.ops)
        result = self.check_live("completed")
        self.assertEqual(result.execution_id,"t305")
        self.assertTrue(result.data["targetDefeated"])
        self.assertNotIn("reward",result.data)
        self.assertNotIn("loot",result.data)
        self.assertEqual(self.session.ops,before)

    async def test_message_alone_has_no_authority(self):
        for text in ("defeated 1/1 requested entities",DEFEATED_ONE+"\n", "chat "+DEFEATED_ONE,
                     DEFEATED_ONE.replace("1/1","1/2"),DEFEATED_ONE.replace("1/1","0/1")):
            self.check_live("unknown",raw=PortResult("completed",text,self.raw.data,"t305"))
        self.check_live("unknown",raw=PortResult("completed",DEFEATED_ONE))
        self.check_live("unknown",raw=PortResult("completed",DEFEATED_ONE,self.raw.data,"t106"))
        self.check_live("unknown",raw=PortResult("completed",DEFEATED_ONE,{},"t305"))
        self.check_live("unknown",child=compile_step(STEP,"other_id"))
        self.check_live("unknown",child=compile_step(dict(STEP,target="zombie"),RID))
        self.check_live("unknown",child=compile_step({"skill":"pickup"},RID))

    async def test_duplicate_task_or_ambiguous_event_keeps_original(self):
        self.port.ledger.begin("second","wrong",self.port.task_connection)
        self.port.ledger.save("second","completed",DEFEATED_ONE,"t305")
        self.check_live("unknown")
        self.db.execute("DELETE FROM calls WHERE id='second'")
        self.db.execute("INSERT INTO early_task_finishes VALUES (?,?,?,?,?,?)",
                        (RID,"e1","t305","numen_hosted.fight.attack","done",DEFEATED_ONE))
        self.check_live("unknown")

    async def test_changed_connection_needs_both_ledgers_and_live_fence(self):
        child=await self.stopped()
        self.check_live("unknown")
        self.assertFalse(await reconcile_finished_attack(self.skills,lambda:False))
        self.session.extra_facts["workPending"]=True
        self.assertFalse(await reconcile_finished_attack(self.skills,lambda:True))
        self.session.extra_facts["workPending"]=False
        self.assertTrue(await reconcile_finished_attack(self.skills,lambda:True))
        self.assertFalse(await reconcile_finished_attack(self.skills,lambda:True))
        self.assertEqual(self.journal.receipt(BODY,RID).data["originalReceipt"],child.model_dump(mode="json"))
        self.assertEqual(self.skills.state()["steps_completed"],1)
        self.assertEqual(self.skills.submit(PARENT,[STEP])["status"],"completed")
        self.assertFalse(any(k in ("call","result") for k,_ in self.session.ops))

    async def test_missing_halt_or_unrelated_followup_fails_closed(self):
        await self.stopped()
        with self.db:
            self.db.execute("UPDATE hosted_stops SET pause_confirmed=0")
        self.assertFalse(await reconcile_finished_attack(self.skills,lambda:True))
        with self.db:
            self.db.execute("UPDATE hosted_stops SET pause_confirmed=1")
        self.port.ledger.begin("foreign","unverified",self.port.task_connection)
        self.assertFalse(await reconcile_finished_attack(self.skills,lambda:True))

    async def test_wrong_goal_and_tally_retain_unknown(self):
        await self.stopped()
        for col,new in (("text",DEFEATED_ONE+" "),("status","failed"),("task","t8"),
                        ("fingerprint","wrong"),("epoch","wrong")):
            old=self.db.execute(f"SELECT {col} FROM calls WHERE id=?",(RID,)).fetchone()[0]
            self.db.execute(f"UPDATE calls SET {col}=? WHERE id=?",(new,RID))
            self.assertFalse(await reconcile_finished_attack(self.skills,lambda:True),col)
            self.db.execute(f"UPDATE calls SET {col}=? WHERE id=?",(old,RID))
        self.skills.attempts.remember(sequence_goal([STEP]),"other")
        self.assertFalse(await reconcile_finished_attack(self.skills,lambda:True))

    async def test_mutation_during_sample_halts_resolution(self):
        await self.stopped()
        async def update(*args):
            self.db.execute("UPDATE calls SET text='' WHERE id=?",(RID,))
            return True
        with patch("meal_read.native_idle",update):
            self.assertFalse(await reconcile_finished_attack(self.skills,lambda:True))
        self.assertEqual(self.skills.state()["status"],"unknown")

    async def test_rollback_on_second_write(self):
        await self.stopped()
        self.journal.db.execute("""CREATE TRIGGER reject_parent BEFORE UPDATE ON dispatch
            WHEN NEW.id='test_background_fight' BEGIN SELECT RAISE(ABORT, 'parent'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            await reconcile_finished_attack(self.skills,lambda:True)
        self.assertFalse(self.journal.receipt(BODY,RID).terminal)
        self.assertFalse(self.journal.receipt(BODY,PARENT).terminal)
