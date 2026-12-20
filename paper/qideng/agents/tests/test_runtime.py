"""Rules for the local player, independent of the Paper runtime."""
import copy
import os
from pathlib import Path
import queue
import sys
import tempfile
import threading
import unittest
import uuid
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from host.process import commands, EOF
from host.visit import Visit
from host.wire777 import expand, vi, LocalPlayer, MAX_EXPANDED


class LocalTests(unittest.TestCase):
    def test_runtime_lock_released_by_owner(self):
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/"test.opening"
            path.write_text("old")
            args=(Path(temp),"test-realm","guest","Guest",str(uuid.uuid4()))
            a=LocalPlayer(*args)
            b=LocalPlayer(*args)
            try:
                a._claim(path)
                with self.assertRaises(RuntimeError):
                    b._claim(path)
                a.close()
                b._claim(path)
            finally:
                a.close()
                b.close()

    def test_frames_preserve_utf8_and_resync_after_long_line(self):
        data="桃花岛".encode()
        q=queue.Queue()
        read,write=os.pipe()
        thread=threading.Thread(target=commands,args=(read,q))
        thread.start()
        try:
            for part in (data[:4],data[4:]+b"\n",b"x"*8192,b"y\n"+data+b"\n"):
                os.write(write,part)
        finally:
            os.close(write)
            thread.join(timeout=3)
            os.close(read)
        self.assertFalse(thread.is_alive())
        self.assertEqual([q.get_nowait() for _ in range(4)],[data,None,data,EOF])

    def test_compression_mismatch(self):
        packet=b"A"*1024
        def frame(n,extra=b""):
            return expand(vi(n)+zlib.compress(packet)+extra).read()
        self.assertEqual(packet,frame(1024))
        for length,extra in ((33,b""),(1025,b""),(1024,b"X"),(MAX_EXPANDED+1,b"")):
            with self.assertRaises(ValueError):
                frame(length,extra)


class VisitTests(unittest.TestCase):
    def setUp(self):
        self.visit=Visit()
        self.friend=dict(uuid="fixture",position=[5.5,65,.5],hostile=False,characterId="r01",bodyGeneration=12)
        self.sample=dict(serverId="demo",actorId="example",generation=11,bodyUuid="self",
                         worldKey="realm:valley",worldUuid="valley",facts=dict(
                         position=[.5,65,.5],alive=True,health=20,food=20,onGround=True,fireTicks=0,
                         menu="CRAFTING",walkCells=[[i,65,0] for i in range(4)],entities=[self.friend]))

    def test_no_invented_target(self):
        for removed in ("bodyGeneration","characterId"):
            s=copy.deepcopy(self.sample)
            s["facts"]["entities"][0].pop(removed)
            self.assertIsNone(Visit().choose(s))

    def test_no_loop(self):
        self.assertEqual(self.visit.choose(self.sample).action,"follow")
        self.assertIsNone(self.visit.choose(self.sample))
        self.assertEqual(self.visit.stopped,"no_progress")
        self.friend["position"]=[1,65,0]
        self.assertIsNone(self.visit.choose(self.sample))

    def test_world_change(self):
        self.visit.choose(self.sample)
        self.sample["worldKey"]="realm:instance"
        self.friend["position"]=[1,65,0]
        self.assertIsNone(self.visit.choose(self.sample))
        self.assertEqual(self.visit.stopped,"location_changed")

    def test_changed_resident(self):
        self.visit.choose(self.sample)
        self.friend["bodyGeneration"]+=1
        self.friend["position"]=[1,65,0]
        self.assertIsNone(self.visit.choose(self.sample))

    def test_emergency(self):
        for delta in ({"health":3},{"food":3},{"fireTicks":5},{"menu":"CHEST"},{"onGround":False},{"alive":False}):
            s=copy.deepcopy(self.sample)
            s["facts"].update(delta)
            self.assertIsNone(Visit().choose(s))
        self.sample["facts"]["entities"].append({"hostile":True,"position":[2,65,1]})
        self.assertIsNone(Visit().choose(self.sample))

    def test_no_reply_without_original_ticket(self):
        self.friend["position"]=[1,65,0]
        q=self.visit.choose(self.sample)
        self.assertEqual(q.action,"talk")
        for field in ("uuid","operationId","bodyGeneration","type","topic"):
            visitor=Visit()
            event=dict(uuid="fixture",operationId="original",bodyGeneration=12,type="resident_reply",topic="work")
            event[field]="different"
            visitor.accept(q,dict(requestId="original",status="completed",terminal=True,verified=True,
                                  action="talk",evidence={"event":event}))
            self.assertEqual(visitor.stopped,"reply_unbound")
