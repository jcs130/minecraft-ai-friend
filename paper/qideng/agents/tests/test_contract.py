"""Adversarial handoff and dispatch-boundary tests. No game, protocol or accounts required."""
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from host.contract import Controller, Turn, operation, Outcome, now_ms, parse


class SimulatedLoss(BaseException):
    """Simulate unclean process exit, bypassing normal exception handling."""


class Driver:
    def __init__(self):
        self.session=dict(serverId="fixture",bootId=str(uuid.uuid4()),actorId="synthetic",bodyUuid=str(uuid.uuid4()),
                          leaseId=str(uuid.uuid4()),generation=1)
        self.where={"worldKey":"minecraft:overworld","worldUuid":str(uuid.uuid4())}
        self.actions={"observe","place","stop"}
        self.case=None
        self.started=threading.Event()
        self.hold=threading.Event()
        self.effects=0

    def read(self):
        return {**self.session,**self.where,"sampledAt":now_ms()+(-1800 if self.case=="late" else 0),"sequence":1}

    def perform(self,t,s):
        if t.request["action"]=="observe":
            return {"sequence":2,"events":[{"text":"transient_utterance"}]}
        if self.case=="before":
            raise SimulatedLoss
        if self.case=="pause":
            self.started.set()
            self.hold.wait(4)
        t.dispatching()
        self.effects+=1
        if self.case=="after":
            raise SimulatedLoss
        if self.case=="disconnect":
            raise ConnectionError("interrupted")
        if self.case=="dimension":
            self.where["worldKey"]="qideng:sky"
            t.verify(self.read())
        return {"at":[1,2,3],"quantity":1}


class Tests(unittest.TestCase):
    def setUp(self):
        self.driver=Driver()
        self.snap=self.driver.read()
        self.temp=tempfile.TemporaryDirectory()
        self.path=Path(self.temp.name)/"ops.sqlite"
        self.ctrl=Controller(self.driver,self.path)
        self.q=operation(self.snap,"placement-a","place",target={"at":[1,2,3]},args={"itemId":"minecraft:dirt"})

    def tearDown(self):
        self.ctrl.journal.close()
        self.temp.cleanup()

    def reopen(self):
        self.ctrl.journal.close()
        self.driver.session.update(bootId=str(uuid.uuid4()),generation=2,leaseId=str(uuid.uuid4()))
        self.ctrl=Controller(self.driver,self.path)

    def test_duplicate_same_id(self):
        self.assertEqual("completed",self.ctrl.execute(self.q)["status"])
        for _ in range(20):
            self.assertTrue(self.ctrl.execute(self.q)["replayed"])
        self.assertEqual(1,self.driver.effects)

    def test_payload_conflict(self):
        self.ctrl.execute(self.q)
        self.assertEqual("request_conflict",self.ctrl.execute({**self.q,"target":{"at":[3,2,1]}})["reason"])
        self.assertEqual(1,self.driver.effects)

    def test_worlds(self):
        for field in ("worldKey","worldUuid"):
            q={**self.q,field:"different", "requestId":"world-"+field}
            self.assertEqual("body_or_world_changed",self.ctrl.execute(q)["reason"])
        self.assertEqual(0,self.driver.effects)

    def test_untrusted_session(self):
        for field in ("serverId","bootId","actorId","bodyUuid","leaseId","generation"):
            q={**self.q,field:2 if field=="generation" else "another"}
            self.assertEqual("stale_lease",self.ctrl.execute(q)["reason"])
        self.assertEqual(0,self.driver.effects)

    def test_contract_shape(self):
        for delta in ({"extra":"unused"},{"schemaVersion":True},{"issuedAt":1.0},{"generation":True},{"action":"DoThing"},
                      {"requestId":"."},{"requestId":"abc"},{"requestId":"x"*49},{"args":[]},{"args":{"x":float("nan")}}):
            self.assertEqual("rejected",self.ctrl.execute({**self.q,**delta})["status"])
        self.assertEqual("unsupported_action",self.ctrl.execute({**self.q,"action":"command"})["reason"])
        self.assertEqual(0,self.driver.effects)

    def test_raw_json_guards(self):
        for s in ('{"a":2,"a":1}','[]','{"x":NaN}','{"args":{"x":null,"x":"test"}}',' '*8193):
            with self.assertRaises(ValueError):
                parse(s)

    def test_request_lifetime(self):
        req={**self.q,"issuedAt":now_ms()-3000,"expiresAt":now_ms()-100}
        self.assertEqual("expired",self.ctrl.execute(req)["status"])
        for i,t in enumerate((31000,-1)):
            q=operation(self.snap,"duration_"+str(i),"place",timeout=t)
            self.assertEqual("invalid_lifetime",self.ctrl.execute(q)["reason"])
        self.assertEqual(0,self.driver.effects)

    def test_observe_not_replayed_as_live(self):
        q=operation(self.snap,"observe_1","observe")
        self.assertIn("events",self.ctrl.execute(q)["evidence"])
        self.assertEqual({"sequence":2,"ephemeral":True},self.ctrl.result("observe_1")["evidence"])
        self.ctrl.close()
        self.assertNotIn(b"transient_utterance",self.path.read_bytes())

    def test_stale_scene(self):
        self.driver.case="late"
        self.assertEqual("stale_sample",self.ctrl.execute(self.q)["reason"])
        self.assertEqual(0,self.driver.effects)

    def test_cancel_busy(self):
        self.driver.case="pause"
        result=[]
        thread=threading.Thread(target=lambda:result.append(self.ctrl.execute(self.q)))
        thread.start()
        try:
            self.assertTrue(self.driver.started.wait(2))
            self.assertEqual("pending",self.ctrl.execute(self.q)["status"])
            self.assertEqual("busy",self.ctrl.execute({**self.q,"requestId":"other-turn"})["reason"])
            self.assertEqual("unknown",self.ctrl.cancel("other-turn")["status"])
            self.assertEqual("pending",self.ctrl.cancel("placement-a")["status"])
        finally:
            self.driver.hold.set()
            thread.join(2)
        self.assertEqual("cancelled",result[0]["status"])
        self.assertEqual(0,self.driver.effects)

    def test_loss_before_send(self):
        self.driver.case="before"
        with self.assertRaises(SimulatedLoss):
            self.ctrl.execute(self.q)
        self.reopen()
        self.assertEqual("cancelled",self.ctrl.result("placement-a")["status"])
        self.assertEqual(0,self.driver.effects)

    def test_loss_after_send(self):
        self.driver.case="after"
        with self.assertRaises(SimulatedLoss):
            self.ctrl.execute(self.q)
        self.reopen()
        self.assertEqual("unknown",self.ctrl.result("placement-a")["status"])
        self.assertEqual("stale_lease",self.ctrl.execute(self.q)["reason"])
        self.assertEqual("prior_effect_unknown",self.ctrl.execute(operation(self.driver.read(),"placement-b","place"))["reason"])
        self.assertEqual("completed",self.ctrl.execute(operation(self.driver.read(),"observe_2","observe"))["status"])
        self.assertEqual(1,self.driver.effects)

    def test_same_actor_different_character_no_read(self):
        self.ctrl.execute(self.q)
        self.driver.session["bodyUuid"]=str(uuid.uuid4())
        self.reopen()
        self.assertEqual("no_record",self.ctrl.result("placement-a")["reason"])

    def test_wrong_dimension_after_write(self):
        self.driver.case="dimension"
        self.assertEqual("unknown",self.ctrl.execute(self.q)["status"])
        self.assertEqual(1,self.driver.effects)

    def test_network_after_write(self):
        self.driver.case="disconnect"
        self.assertEqual("unknown",self.ctrl.execute(self.q)["status"])
        self.assertEqual("unknown",self.ctrl.execute(self.q)["status"])
        self.assertEqual(1,self.driver.effects)


if __name__=="__main__":
    unittest.main()
