"""Platform-independent exclusive body dispatch and original-operation journal.

The transport supplies a live identity, a sampled world and the evidence. The
host stamps IDs outside the model. An operation can be queried after reconnect,
but the original packet is never resent by receipt lookup or startup.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import re
import sqlite3
import threading
import time
from typing import Callable


def now_ms():
    return time.time_ns() // 1_000_000


def canonical(v):
    return json.dumps(v, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",",":"))


def no_duplicates(pairs):
    out = {}
    for k,v in pairs:
        if k in out:
            raise ValueError("duplicate property")
        out[k]=v
    return out


def parse(raw):
    if len(raw)>8192:
        raise ValueError("oversize")
    data=json.loads(raw,object_pairs_hook=no_duplicates)
    if not isinstance(data,dict) or len(canonical(data).encode())>8192:
        raise ValueError("request object required")
    return data


IDENTITY=("serverId","bootId","actorId","bodyUuid","generation","leaseId")
WORLD=("worldKey","worldUuid")
FIELDS=set(IDENTITY+WORLD+("schemaVersion","issuedAt","expiresAt","requestId","action","target","args"))
KEY=re.compile(r"[a-zA-Z0-9_-]{8,48}")
DEADLINE_MS=30000
# Only the following actions are safe to begin while an effect is unknown.
INSPECT=frozenset({"observe","inventory","stop"})
FINAL=frozenset({"rejected","expired","cancelled","completed","failed"})


def operation(snapshot,request_id,action,*,target=None,args=None,timeout=12000):
    when=now_ms()
    return {**{k:snapshot[k] for k in IDENTITY+WORLD},
            "schemaVersion":1,"issuedAt":when,"expiresAt":when+timeout,
            "requestId":request_id,"action":action,"target":{} if target is None else target,
            "args":{} if args is None else args}


class Outcome(Exception):
    def __init__(self,status,reason,evidence=None):
        if status not in FINAL | {"unknown"}:
            raise ValueError("bad status")
        self.status=status
        self.reason=reason
        self.evidence=evidence or {}
        super().__init__(reason)


def fail(reason):
    raise Outcome("rejected",reason)


@dataclass
class Turn:
    request: dict
    cancelled: threading.Event
    begin: Callable
    entered: bool=False

    def check(self):
        if self.cancelled.is_set():
            raise Outcome("cancelled" if not self.entered else "unknown","cancel_requested")
        if now_ms() >= self.request["expiresAt"]:
            raise Outcome("expired" if not self.entered else "unknown","deadline")

    def verify(self,sample):
        self.check()
        if any(self.request[k]!=sample.get(k) for k in IDENTITY+WORLD):
            raise Outcome("unknown" if self.entered else "rejected","body_or_world_changed")
        if not -250<=now_ms()-sample["sampledAt"]<=1500:
            raise Outcome("unknown" if self.entered else "rejected","stale_sample")
        return sample

    def dispatching(self):
        self.check()
        if not self.entered:
            self.begin()
            self.entered=True


class Journal:
    """One journal per operator installation. Never persist raw chat, account secrets or model input."""
    def __init__(self,path,identity):
        self.db=sqlite3.connect(path, timeout=3,check_same_thread=False)
        self.db.execute("pragma synchronous=full")
        self.db.execute("pragma journal_mode=wal")
        self.db.execute("""create table if not exists receipts(
            subject text not null,rid text not null, fingerprint text not null, verb text not null,
            state text not null, stamp text not null, reply text, primary key(subject,rid))""")
        self.db.execute("create index if not exists uncertain on receipts(subject,state)")
        self.subject=canonical([identity[k] for k in ("serverId","actorId","bodyUuid")])
        with self.db:
            # An exclusive authenticated seat is obtained BEFORE opening this journal.
            self.db.execute("update receipts set state='lost' where subject=? and state='dispatching'",(self.subject,))
            self.db.execute("update receipts set state='aborted' where subject=? and state='queued'",(self.subject,))

    def get(self,rid):
        row=self.db.execute("select fingerprint,state,stamp,reply from receipts where subject=? and rid=?",
                            (self.subject,rid)).fetchone()
        if row is None:
            return None
        fp,state,stamp,reply=row
        if reply:
            return fp,json.loads(reply)
        v=json.loads(stamp)
        status,reason={"lost":("unknown","interrupted_after_dispatch_boundary"),
                       "aborted":("cancelled","interrupted_before_dispatch")}.get(state,("pending",state))
        return fp,{**v,"status":status,"reason":reason,"terminal":status in FINAL,
                   "verified":status=="cancelled","retryAllowed":False,"evidence":{}}

    def pending(self):
        return [row[0] for row in self.db.execute("""select rid from receipts where subject=?
                    and state in ('lost','unknown') order by rowid limit 8""",(self.subject,))]

    def queue(self,q,fp,stamp):
        with self.db:
            self.db.execute("insert into receipts values(?,?,?,?,'queued',?,null)",
                            (self.subject,q['requestId'],fp,q['action'],canonical(stamp)))

    def advance(self,rid,state,reply=None):
        expected="('queued')" if state=="dispatching" else "('queued','dispatching')"
        with self.db:
            cursor=self.db.execute(f"update receipts set state=?, reply=? where subject=? and rid=? and state in {expected}",
                                   (state,canonical(reply) if reply else None,self.subject,rid))
            if cursor.rowcount!=1:
                raise RuntimeError("operation already sealed")

    def close(self):
        self.db.close()


class Controller:
    """No hidden backlog. Only one body turn, cancel by original ID, never by nickname."""
    def __init__(self,driver,path):
        self.driver=driver
        self.identity={k:driver.session[k] for k in IDENTITY}
        self.journal=Journal(path,self.identity)
        self.lock=threading.RLock()
        self.turn=None
        self.closed=False

    def _receipt(self,rid,status,reason,evidence=None,stamp=None):
        return {**(stamp or self.identity),"schemaVersion":1,"requestId":rid,"status":status,
                "reason":reason,"sampledAt":now_ms(),"terminal":status in FINAL,
                "verified":status in FINAL,"evidence":evidence or {},"retryAllowed":False}

    def result(self,rid):
        if not isinstance(rid,str) or not KEY.fullmatch(rid):
            return self._receipt(None,"rejected","invalid_request_id")
        with self.lock:
            old=self.journal.get(rid)
            return {**old[1],"replayed":True} if old else self._receipt(rid,"unknown","no_record")

    def cancel(self,rid):
        with self.lock:
            if self.turn is not None and self.turn.request["requestId"]==rid:
                self.turn.cancelled.set()
            return self.result(rid)

    def _begin(self,rid):
        with self.lock:
            self.journal.advance(rid,"dispatching")

    def execute(self,q,begun=None):
        if not isinstance(q,dict) or not isinstance(q.get("requestId"),str) or not KEY.fullmatch(q["requestId"]):
            return self._receipt(None,"rejected","invalid_request_id")
        rid=q["requestId"]
        reject=lambda why:self._receipt(rid,"rejected",why)
        if set(q)!=FIELDS or any(type(q[k]) is not int for k in ("schemaVersion","issuedAt","expiresAt","generation")) \
                or q["schemaVersion"]!=1 or not isinstance(q["args"],dict) or not isinstance(q["target"],dict) \
                or not isinstance(q["action"],str) or not re.fullmatch(r"[a-z_]{2,32}",q["action"]):
            return reject("schema")
        # Check the submitting connection even on replay. After reconnect use result(rid).
        if any(q[k]!=v for k,v in self.identity.items()):
            return reject("stale_lease")
        if not all(isinstance(q[k],str) and len(q[k])<=160 for k in WORLD):
            return reject("world_required")
        try:
            encoded=canonical(q).encode()
            if len(encoded)>8192:
                return reject("request_too_large")
            q=json.loads(encoded)
            fp=hashlib.sha256(encoded).hexdigest()
        except (ValueError,TypeError,RecursionError):
            return reject("bad_payload")
        with self.lock:
            old=self.journal.get(rid)
            if old:
                return {**old[1],"replayed":True} if old[0]==fp else reject("request_conflict")
            if self.closed:
                return reject("detached")
            if self.turn is not None:
                return reject("busy")
            if q["action"] not in self.driver.actions:
                return reject("unsupported_action")
            stamp={k:q[k] for k in IDENTITY+WORLD+("schemaVersion","issuedAt","expiresAt","requestId","action")}
            stamp["sampledAt"]=now_ms()
            self.journal.queue(q,fp,stamp)
            turn=self.turn=Turn(q,threading.Event(),lambda:self._begin(rid))
            if begun is not None:
                begun.set()
        try:
            issued=q["issuedAt"]
            if issued>now_ms()+250 or not 0<q["expiresAt"]-issued<=DEADLINE_MS:
                fail("invalid_lifetime")
            turn.check()
            if q["action"] not in INSPECT and self.journal.pending():
                fail("prior_effect_unknown")
            observed=turn.verify(self.driver.read())
            proof=self.driver.perform(turn,observed)
            if not proof:
                raise Outcome("unknown" if turn.entered else "failed","missing_evidence")
            reply=self._receipt(rid,"completed","verified",proof,stamp)
        except Outcome as result:
            reply=self._receipt(rid,result.status,result.reason,result.evidence,stamp)
        except Exception:
            reply=self._receipt(rid,"unknown" if turn.entered else "failed","transport_or_proof_error",stamp=stamp)
        with self.lock:
            try:
                # Observations may contain transient speech. Only store the sequence and public fact of observation.
                stored=reply
                if q["action"] in INSPECT and reply["status"]=="completed":
                    stored={**reply,"evidence":{"sequence":reply["evidence"].get("sequence"),"ephemeral":True}}
                self.journal.advance(rid,reply["status"],stored)
                return reply
            finally:
                self.turn=None

    def close(self):
        with self.lock:
            if self.turn:
                self.turn.cancelled.set()
                raise RuntimeError("drain current action before closing")
            self.closed=True
            self.journal.close()
