"""Local movement edges never imply an interaction or the ability to cross an unseen cell."""
from pathlib import Path
import struct
import sys
import threading
import types
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from host.actions import Actions,step_pairs,walk_path,stride,reachable
from host.contract import Turn,Outcome,operation,now_ms


class Walk(unittest.TestCase):
    def setUp(self):
        self.low=(8,64,9)
        self.high=(9,65,9)
        self.end=(10,64,9)
        self.f={"position":[8.5,64.,9.5],"walkCells":[list(p) for p in (self.low,self.high,self.end)],
                "stepEdges":[[0,1],[2,1]],"onGround":True,"alive":True,"inWater":False}
        self.scene={"serverId":"loop","bootId":"boot","actorId":"a","bodyUuid":"uid",
                    "generation":1,"leaseId":"t","worldKey":"minecraft:overworld","worldUuid":"w",
                    "facts":self.f,"sampledAt":now_ms(),"sequence":1}

    def test_both_directions(self):
        self.assertEqual(walk_path(self.f,self.end),[self.high,self.end])
        self.f["position"]=[10.5,64,9.5]
        self.assertEqual(walk_path(self.f,self.low),[self.high,self.low])

    def test_sample_filters_unreachable_and_reindexes(self):
        self.f["walkCells"].insert(0,[9,64,4])
        self.f["stepEdges"]=[[3,2],[1,2]]
        reachable(self.f)
        self.assertEqual(self.f["stepEdges"],[[0,1],[2,1]])
        self.assertEqual(walk_path(self.f,self.end),[self.high,self.end])
        self.f["stepEdges"]=[]
        reachable(self.f)
        self.assertEqual(self.f["walkCells"],[list(self.low)])

    def test_only_ground_and_one_segment(self):
        self.f["stepEdges"]=[]
        self.f["walkCells"]=[[i,64,9] for i in range(8,20)]
        reachable(self.f)
        self.assertEqual(len(self.f["walkCells"]),9)
        self.f["onGround"]=False
        reachable(self.f)
        self.assertFalse(self.f["walkCells"])

    def test_old_host_and_malformed_edges(self):
        self.f.pop("stepEdges")
        self.assertIsNone(walk_path(self.f,self.high))
        for edge in ([-1,1],[0,3],[1,0],[0,True],[0,1,2],[0,0],{},[0,2]):
            self.f["stepEdges"]=[edge]
            self.assertFalse(step_pairs(self.f))
            self.assertIsNone(walk_path(self.f,self.end))

    def test_no_diagonal_or_gap(self):
        for dest in ([10,65,9],[9,65,10],[8,65,9],[9,66,9],[9,66.5,9]):
            self.f["walkCells"][1]=dest
            self.assertFalse(step_pairs(self.f))
            self.assertIsNone(walk_path(self.f,tuple(dest)))

    def test_jump_motion(self):
        src=(.5,-60,.5)
        for x,z in ((1,0),(-1,0),(0,1),(0,-1)):
            dest=(x+.5,-59,z+.5)
            rising=list(stride(src,dest))
            falling=list(stride(dest,src))
            self.assertEqual(rising[-1],(dest,True))
            self.assertEqual(falling[-1],(src,True))
            self.assertTrue(all(not flag for _,flag in rising[:-1]))
            self.assertTrue(all(-60.01<=at[1]<=-58.74 for at,_ in rising))
            self.assertTrue(all(at[1]>=-59 for at,_ in rising[2:]))
            self.assertTrue(all(at[1]==-59 and flag for at,flag in falling[:4]))
            self.assertTrue(all(not flag for _,flag in falling[4:-1]))
            self.assertEqual(len(rising),9)
            self.assertEqual(len(falling),10)

    def test_illegal_step(self):
        for pos in ((.8,1.,0.),(1.,2.,0.),(1.,1.,1.),(0.,-1.,0.)):
            with self.assertRaises(ValueError): list(stride((0.,0.,0.),pos))

    def test_changed_scene_stops_segment(self):
        sent=[]
        def send(ident,data): sent.append(struct.unpack(">dddffB",data))
        def read(detail):
            self.f.update(position=[9.5,65.,9.5],stepEdges=[[0,1]])
            return {**self.scene,"sampledAt":now_ms(),"sequence":2}
        a=Actions(types.SimpleNamespace(session={},corrections=0,_packet=send,read=read))
        turn=Turn(operation(self.scene,"localstep","move"),threading.Event(),lambda:None)
        with self.assertRaises(Outcome) as c:a.move(turn,self.scene,self.end)
        self.assertEqual((c.exception.status,c.exception.reason),("failed","path_changed"))
        self.assertEqual(c.exception.evidence["steps"],1)
        self.assertEqual(len(sent),9)
        self.assertEqual(sent[-1][:3],(9.5,65.,9.5))

    def test_teleport_before_stride(self):
        turn=Turn(operation(self.scene,"walkbound","move"),threading.Event(),lambda:None)
        a=Actions(types.SimpleNamespace(session={},corrections=1))
        with self.assertRaises(Outcome) as c:a.move(turn,self.scene,self.high)
        self.assertEqual(c.exception.reason,"position_correction")
        self.assertFalse(turn.entered)


if __name__=="__main__":
    unittest.main()
