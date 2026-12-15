"""Owner-side transport used by the local demonstrator and Python controllers."""
from __future__ import annotations

import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import uuid

from .contract import IDENTITY, canonical, operation


class HostedPlayer:
    """Start one pre-bound player. This class deliberately has no sender/console override."""
    def __init__(self,profile):
        self.root=Path(__file__).resolve().parent.parent
        self.profile=Path(profile).resolve(strict=True)
        self.latest=None
        self.incoming=queue.Queue(8)
        self.proc=None

    def __enter__(self):
        if self.proc is not None:
            raise RuntimeError("one controller only")
        self.proc=subprocess.Popen([sys.executable,"-E","-s","-B","-m","host","--profile",str(self.profile)],
                cwd=self.root,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                env={k:v for k,v in os.environ.items() if k.upper() in
                    ("PATH","TEMP","TMP","TMPDIR","WINDIR","SYSTEMROOT","LANG","LC_ALL","LOCALAPPDATA","HOME")})
        def receive():
            try:
                while data:=self.proc.stdout.readline(262144):
                    if not data.endswith(b"\n"):
                        return
                    self.incoming.put(json.loads(data))
            finally:
                self.incoming.put(None)
        self.reader=threading.Thread(target=receive,daemon=True)
        self.reader.start()
        try:
            row=self.pull(55)
            if row.get("type")!="ready" or row.get("protocol")!=777 or row.get("bodyKind")!="paper_player":
                raise ConnectionError("no verified body")
            self.ready=row
            return self
        except BaseException:
            self.close()
            raise

    def pull(self,timeout):
        try:
            row=self.incoming.get(timeout=timeout)
        except queue.Empty:
            raise TimeoutError("no receipt; reconcile original request ID") from None
        if not isinstance(row,dict) or row.get("schemaVersion")!=1:
            raise ConnectionError("controller offline")
        return row

    def send(self,op,**args):
        tag=uuid.uuid4().hex
        payload={"schemaVersion":1,"callId":tag,"op":op,**args}
        self.proc.stdin.write((canonical(payload)+"\n").encode("utf8"))
        self.proc.stdin.flush()
        return tag

    def call(self,op,**args):
        key=self.send(op,**args)
        row=self.pull(38)
        if row.get("callId")!=key or row["type"]=="rejected":
            raise RuntimeError("uncorrelated response or busy; check original request")
        if row["type"]!="result":
            return row
        reply=row["receipt"]
        rid=args["request"]["requestId"] if op=="submit" else args["requestId"]
        if (reply.get("requestId")!=rid or reply.get("schemaVersion")!=1 or
                any(reply.get(k)!=self.ready[k] for k in ("serverId","actorId","bodyUuid"))):
            raise RuntimeError("receipt not bound to character")
        if op=="submit" and any(reply.get(k)!=self.ready[k] for k in IDENTITY):
            raise RuntimeError("receipt not bound to current controller")
        return reply

    def act(self,request_id,verb,*,target=None,args=None,timeout=12000):
        if self.latest is None and verb!="observe":
            raise RuntimeError("observation required")
        if verb in ("follow","interact","greet") and isinstance(target,dict) and set(target)=={"uuid"}:
            seen=next((e for e in self.latest["facts"].get("entities",()) if e.get("uuid")==target["uuid"]),None)
            if seen and "characterId" in seen:
                target={**target,"generation":seen.get("bodyGeneration"),"characterId":seen["characterId"]}
        return self.call("submit",request=operation(self.latest or self.ready,request_id,verb,
                                                    target=target,args=args,timeout=timeout))

    def observe(self):
        # Acquire a current spatial fence via a state query after teleport/death.
        state=self.call("poll")
        if state["currentRequestId"] is not None:
            raise RuntimeError("body is busy")
        result=self.call("sample")
        if result.get("type")!="snapshot" or any(result.get(k)!=self.ready[k] for k in IDENTITY):
            raise RuntimeError("stale observation")
        self.latest=result
        return self.latest

    def close(self):
        if self.proc is None:
            return
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        try:
            self.proc.wait(35)
        except subprocess.TimeoutExpired:
            # Only this owned child can be terminated after the bounded drain.
            self.proc.terminate()
            self.proc.wait(6)
        self.reader.join(2)
        self.proc.stdout.close()

    def __exit__(self,*exc):
        self.close()
