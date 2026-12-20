"""Initial handshake timing, same-body follow and post-dialogue movement guards."""
import copy
import io
from pathlib import Path
import struct
import sys
import threading
import types
import unittest
from unittest.mock import Mock, patch

AGENTS=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(AGENTS),str(AGENTS/"it")]
from host.actions import Actions,bind_actor
from host.client import HostedPlayer
from host.contract import Turn,Outcome,now_ms,operation
from host.wire777 import LocalPlayer,vi
from outing import original_route,proposals
from frontier_trade import open_counter


class Login(unittest.TestCase):
    def setUp(self):
        self.wire=object.__new__(LocalPlayer)
        self.wire.loaded=threading.Event()
        self.wire.phase="play"
        self.wire.stop=Mock()
        self.wire.stop.wait.return_value=False
        self.wire.pose=(0.,0.,0.,0.,0.)
        self.wire.spawn_ack=True
        self.wire.corrections=0
        self.sent=[]
        self.wire._packet=lambda tag,data=b"":self.sent.append((tag,data))

    def correction(self,nonce,y):
        self.wire._accept(0x49,io.BytesIO(vi(nonce)+struct.pack(">ddd24xffI",.5,y,2.5,11.,3.,0)))

    def test_exact_ack_then_followup(self):
        self.correction(19,71.)
        self.assertTrue(self.wire.loaded.is_set())
        self.assertEqual(self.sent,[(0,vi(19)+struct.pack(">dddff",.5,71.,2.5,11.,3.)),(0x2c,b"")])
        self.correction(27,72.)
        self.wire.stop.wait.assert_called_once_with(.15)
        self.assertEqual(self.sent[2:],[(0,vi(27)+struct.pack(">dddff",.5,72.,2.5,11.,3.))])

    def test_stop_during_initial_spawn(self):
        self.wire.stop.wait.return_value=True
        self.correction(9,-60.)
        self.assertFalse(self.wire.loaded.is_set())
        self.assertFalse(self.sent)


class Identity(unittest.TestCase):
    def setUp(self):
        self.person=dict(uuid="merchant",entityId=17,type="minecraft:villager",hostile=False,eyeHeight=1.6,
                         characterId="shop-merchant",bodyGeneration=12,position=[.5,71.,-3.5])
        self.target=dict(uuid="merchant",characterId="shop-merchant",generation=12)
        self.facts=dict(position=[.5,71.,.5],walkCells=[[0,71,-z] for z in range(5)],
                        onGround=True,inWater=False,alive=True,menu="CRAFTING",entities=[self.person])
        self.row=dict(serverId="loop",bootId="b",actorId="a",bodyUuid="visitor",generation=9,
                      leaseId="l",worldKey="minecraft:overworld",worldUuid="one",facts=self.facts,
                      sequence=2,sampledAt=now_ms())
        self.event={**self.person,"type":"resident_reply"}

    def test_pins_generation_on_normal_client(self):
        player=object.__new__(HostedPlayer)
        player.latest=self.row
        player.call=lambda op,request:request
        for verb in ("greet","interact","follow"):
            request=player.act("shopwalk",verb,target={"uuid":"merchant"})
            self.assertEqual(request["target"],self.target)
        self.person.pop("characterId")
        self.person.pop("bodyGeneration")
        self.assertEqual(player.act("shopwalk","greet",target={"uuid":"merchant"})["target"],{"uuid":"merchant"})

    def test_wrong_identity_refused(self):
        for mismatch in (dict(generation=11),dict(generation=True),dict(characterId="other"),
                         dict(characterId=""),dict(missing="x")):
            with self.assertRaises(Outcome):
                bind_actor({**self.target,**mismatch},self.person)
        with self.assertRaises(Outcome):
            bind_actor(self.target,None)

    def test_follow_stops_after_identity_change(self):
        for delta in ({"bodyGeneration":13},{"characterId":"other"},{"uuid":"other"},
                      {"entityId":18},{"hostile":True}):
            step=copy.deepcopy(self.row)
            step["facts"]["entities"][0].update(delta)
            step["facts"]["position"]=[.5,71,-.5]
            agent=Actions(types.SimpleNamespace(session={},window=None))
            agent._stride=Mock(return_value=step)
            turn=Turn(operation(self.row,"stopstep","follow",target=self.target),threading.Event(),lambda:None)
            with self.assertRaises(Outcome) as e:
                agent.perform(turn,self.row)
            self.assertEqual(e.exception.reason,"follow_target_changed")
            self.assertEqual(e.exception.evidence["steps"],1)
            self.assertEqual(agent._stride.call_count,1)

    def test_change_while_aiming_blocks_interaction(self):
        self.person["position"]=[1.5,71,.5]
        changed=copy.deepcopy(self.row)
        changed["facts"]["entities"][0]["bodyGeneration"]+=1
        agent=Actions(types.SimpleNamespace(session={},window=None))
        agent.face=Mock(return_value=changed)
        agent._send=Mock()
        turn=Turn(operation(self.row,"testturn","interact",target=self.target),threading.Event(),lambda:None)
        with self.assertRaises(Outcome) as e:
            agent.perform(turn,self.row)
        self.assertEqual(e.exception.reason,"entity_moved")
        agent._send.assert_not_called()

    def test_explicit_approach_then_open_same_merchant(self):
        after=copy.deepcopy(self.row)
        after["facts"]["position"]=[.5,71,-1.5]
        player=Mock()
        player.observe.side_effect=[self.row,after]
        act=Mock(return_value={"steps":2,"uuid":"merchant"})
        open_counter(player,act,self.row,self.event)
        self.assertEqual([c.args for c in act.call_args_list],[("follow",self.target),("interact",self.target)])

    def test_approach_does_not_authorize_changed_or_distant_shop(self):
        for kind in ("world","identity","distance"):
            after=copy.deepcopy(self.row)
            if kind=="world": after["worldUuid"]="other"
            if kind=="identity": after["facts"]["entities"][0]["bodyGeneration"]+=1
            player=Mock()
            player.observe.side_effect=[self.row,after]
            act=Mock(return_value={"steps":2,"uuid":"merchant"})
            with self.assertRaises(AssertionError):
                open_counter(player,act,self.row,self.event)
            act.assert_called_once_with("follow",self.target)

    @patch("outing.time.sleep")
    def test_brief_traffic_keeps_original_proposal(self,_sleep):
        self.person["position"]=[2.5,71,.5]
        goal=proposals(self.row)["north"]
        blocked=copy.deepcopy(self.row)
        blocked["facts"]["walkCells"]=[[0,71,0]]
        self.assertNotIn("north",proposals(blocked))
        player=Mock()
        player.observe.side_effect=[blocked,self.row]
        self.assertIs(original_route(player,self.row,"merchant","north",goal,2),self.row)
        self.assertEqual(player.observe.call_count,2)
        player.act.assert_not_called()

    @patch("outing.time.sleep")
    def test_no_changed_goal_or_lease(self,_sleep):
        for mode in ("lease","shorter","gone"):
            change=copy.deepcopy(self.row)
            if mode=="lease": change["leaseId"]="different"
            if mode=="shorter": change["facts"]["walkCells"].pop()
            if mode=="gone": change["facts"]["entities"]=[]
            player=Mock()
            player.observe.return_value=change
            with self.assertRaises(AssertionError):
                original_route(player,self.row,"merchant","north",[0,71,-4],2)
            player.act.assert_not_called()


if __name__=="__main__":
    unittest.main()
