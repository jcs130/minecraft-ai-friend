"""Closed personal conversation vocabulary and identity proofs."""
from pathlib import Path
import sys
import unittest
from types import SimpleNamespace
import uuid

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from host.actions import Actions
from host.contract import Outcome


class PartnerConsult(unittest.TestCase):
    def setUp(self):
        self.uid=str(uuid.uuid4())
        self.actor="buddy_"+uuid.uuid4().hex
        self.target=dict(uuid=self.uid,generation=5,companionId=self.actor)
        self.body=dict(state="present",actorId=self.actor,bodyUuid=self.uid,generation=5,position=[2,0,0])
        self.facts=dict(companion=self.body,position=[0,0,0],canConsultCompanion=True)
        self.request="trial_personal_1"
        self.event=dict(seq=3,type="partner_reply",uuid=self.uid,actorId=self.actor,bodyGeneration=5,
                        operationId=self.request,occurredAt=14,intent="work",cancelled=False,text="我们去看看吧。",voiceQueued=False)

    def attempt(self,topic="work",override=None):
        sample=dict(facts=self.facts,sampledAt=10,sequence=1)
        class Driver:
            def _send(driver,t,n,b):
                self.assertEqual(n,7)
                self.assertEqual(b[1:].decode(),f"partner consult {self.actor} {self.uid} 5 work {self.request}")
            def await_event(driver,t,last,kind,timeout,**match):
                self.assertEqual((last,kind,match),(1,"partner_reply",dict(operationId=self.request,intent="work")))
                return dict(sequence=4,sampledAt=15),{**self.event,**(override or {})}
        return Actions.consult(Driver(),SimpleNamespace(request={"requestId":self.request}),sample,self.target,dict(topic=topic))

    def test_receipt_separate_from_external_content(self):
        r=self.attempt()
        self.assertTrue(r["answered"])
        self.assertNotIn("text",r["event"])
        self.assertFalse(r["event"]["voiceQueued"])

    def test_no_consent_mutation_or_free_text(self):
        for value in ("on","off","study","allow","name","role","deny","recall","care now","/tell","work\n",None,{}):
            with self.subTest(value=value),self.assertRaises(Outcome) as e:self.attempt(value)
            self.assertEqual(e.exception.status,"rejected")

    def test_identity_generation_state_and_distance(self):
        for k,v in [("actorId","other"),("state","paused"),("state","not_in_sight"),("generation",4),
                    ("bodyUuid",str(uuid.uuid4())),("position",[8.1,0,0]),("generation",True)]:
            self.facts["companion"]={**self.body,k:v}
            with self.subTest(value=v),self.assertRaises(Outcome) as e:self.attempt()
            self.assertEqual(e.exception.status,"rejected")

    def test_no_permission_no_call(self):
        for value in [False,None,1,"true"]:
            self.facts["canConsultCompanion"]=value
            with self.assertRaises(Outcome) as e:self.attempt()
            self.assertEqual(e.exception.reason,"companion_questions_disabled")

    def test_stale_or_mismatched_receipt_never_success(self):
        for k,v in [("actorId","other"),("uuid","other"),("bodyGeneration",6),("occurredAt",9),("occurredAt",16),
                    ("text",""),("text",{}),("voiceQueued",1),("cancelled",1)]:
            with self.subTest(key=k),self.assertRaises(Outcome) as e:self.attempt(override={k:v})
            self.assertEqual(e.exception.status,"unknown")
