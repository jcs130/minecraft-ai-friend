"""One local stdio owner. No public HTTP, tokens in argv or operator command API."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import contextlib
import os
from pathlib import Path
import queue
import stat
import sys
import threading

from .contract import Controller, IDENTITY, WORLD, KEY, canonical, parse
from .actions import Actions
from .wire777 import LocalPlayer


def private_bytes(path: Path, limit: int) -> bytes:
    # A POSIX file shared with other Unix users isn't a private profile. On
    # Windows the deployment user owns the directory and sets NTFS ACLs.
    meta=path.lstat()
    if not stat.S_ISREG(meta.st_mode) or meta.st_size>limit:
        raise ValueError("local regular file required")
    if os.name!="nt" and (meta.st_uid!=os.geteuid() or meta.st_mode&0o077):
        raise ValueError("restrict local file to the runtime user")
    data=path.read_bytes()
    if len(data)>limit:
        raise ValueError("profile too large")
    return data


@contextlib.contextmanager
def player(profile: Path):
    conf=parse(private_bytes(profile,4096))
    if set(conf)!={"schemaVersion","serverId","actorId","account","bodyUuid","seatDirectory",
                   "stateDirectory","authFile"} or type(conf["schemaVersion"]) is not int or conf["schemaVersion"]!=1:
        raise ValueError("profile fields")
    root=profile.parent.resolve(strict=True)
    seat=(root/conf["seatDirectory"]).resolve(strict=True)
    data=(root/conf["stateDirectory"]).resolve(strict=True)
    auth=root/conf["authFile"]
    if not data.is_dir() or data==seat or seat in data.parents or seat in auth.resolve().parents:
        raise ValueError("separate server and runtime directories required")
    if os.name!="nt" and (data.stat().st_uid!=os.geteuid() or data.stat().st_mode&0o077):
        raise ValueError("private state directory required")
    wire=LocalPlayer(seat,conf["serverId"],conf["actorId"],conf["account"],conf["bodyUuid"])
    try:
        wire.connect(private_bytes(auth,70).decode("ascii").rstrip("\r\n"))
        ctrl=Controller(Actions(wire),data/(conf["actorId"]+".sqlite"))
        try:
            yield ctrl
        finally:
            ctrl.close()
    finally:
        wire.close()


def welcome(ctrl):
    row=ctrl.driver.read()
    return {"type":"ready","schemaVersion":1,"bodyKind":"paper_player","protocol":777,
            **{k:row[k] for k in (*IDENTITY,*WORLD,"sequence","sampledAt")},
            "methods":[m for m in ctrl.driver.actions
                       if (m!="say" or row["facts"].get("nearbyChat") is True)
                       and (m!="consult" or row["facts"].get("canConsultCompanion") is True)],
            "unresolvedRequestIds":ctrl.journal.pending()}


EOF=object()


def commands(fd, destination):
    """Bounded, UTF-8 NDJSON. Does not retain model messages on disk."""
    data=bytearray()
    discard=False
    try:
        while True:
            block=os.read(fd,8192)
            if not block:
                return
            # A frame ends only with LF, not a control character in the JSON.
            start=0
            while True:
                end=block.find(b"\n",start)
                part=block[start:end if end>=0 else None]
                if not discard:
                    if len(data)+len(part)>8192:
                        discard=True
                        data.clear()
                    else:
                        data.extend(part)
                if end<0:
                    break
                destination.put(None if discard else bytes(data))
                data.clear()
                discard=False
                start=end+1
    finally:
        destination.put(EOF)


def message(call_id,payload):
    return {"schemaVersion":1,"callId":call_id,**payload}


def serve(ctrl,fd=None,write=None):
    wire=ctrl.driver.wire
    if write is None:
        def write(payload):
            sys.stdout.buffer.write((canonical(payload)+"\n").encode("utf8"))
            sys.stdout.buffer.flush()
    write(welcome(ctrl))
    inbox=queue.Queue(4)
    thread=threading.Thread(target=commands,args=(sys.stdin.fileno() if fd is None else fd,inbox),
                            name="agent-stdin",daemon=True)
    thread.start()
    inflight=None
    current=None
    args=None
    status="input_closed"
    with ThreadPoolExecutor(max_workers=1,thread_name_prefix="turn") as worker:
        try:
            while True:
                if inflight is not None and inflight.done():
                    write(message(current,{"type":"result","receipt":inflight.result()}))
                    inflight=None
                    current=args=None
                if wire.stop.is_set():
                    status="disconnected"
                    break
                try:
                    data=inbox.get(timeout=.05)
                except queue.Empty:
                    continue
                if data is EOF:
                    break
                tag=None
                try:
                    req=parse(data.decode("utf-8")) if data is not None else {}
                    if (type(req.get("schemaVersion")) is not int or req["schemaVersion"]!=1
                            or not isinstance(req.get("callId"),str) or not KEY.fullmatch(req["callId"])):
                        raise ValueError("missing call")
                    tag=req["callId"]
                    if tag==current:
                        raise ValueError("duplicate active call")
                    op=req["op"]
                    keys=set(req)-{"schemaVersion","callId","op"}
                    if op in {"receipt","cancel"} and keys=={"requestId"}:
                        fn=ctrl.result if op=="receipt" else ctrl.cancel
                        write(message(tag,{"type":"result","receipt":fn(req["requestId"])}))
                    elif op=="submit" and keys=={"request"}:
                        if inflight is not None:
                            same=canonical(args)==canonical(req["request"])
                            if same:
                                write(message(tag,{"type":"result","receipt":ctrl.result(args["requestId"])}))
                            else:
                                write(message(tag,{"type":"rejected","reason":"busy"}))
                            continue
                        current=tag
                        args=req["request"]
                        begun=threading.Event()
                        inflight=worker.submit(ctrl.execute,args,begun)
                        inflight.add_done_callback(lambda _, flag=begun:flag.set())
                        # A cancel cannot slip between accepting a request and installing its turn.
                        begun.wait()
                    elif op in {"sample","listen"} and not keys:
                        if inflight is not None:
                            write(message(tag,{"type":"rejected","reason":"busy"}))
                            continue
                        try:
                            # No action, no persistence. This also refreshes both world identifiers after travel.
                            snap=ctrl.driver.read() if op=="sample" else ctrl.driver.wire.listen()
                        except Exception:
                            write(message(tag,{"type":"rejected","reason":"sample_unavailable"}))
                        else:
                            write(message(tag,snap))
                    elif op=="close" and not keys:
                        status="requested"
                        write(message(tag,{"type":"draining"}))
                        break
                    elif op=="poll" and not keys:
                        with ctrl.lock:
                            active=ctrl.turn.request["requestId"] if ctrl.turn else None
                            pending=ctrl.journal.pending()
                        write(message(tag,{"type":"state","currentRequestId":active,"unresolvedRequestIds":pending}))
                    else:
                        raise ValueError("unknown method")
                except (ValueError,KeyError,TypeError,RecursionError):
                    write(message(tag,{"type":"rejected","reason":"invalid_request"}))
        finally:
            if inflight is not None:
                if isinstance(args,dict) and "requestId" in args:
                    ctrl.cancel(args["requestId"])
                write(message(current,{"type":"result","receipt":inflight.result()}))
    write({"schemaVersion":1,"type":"closed","reason":status})
    return 0 if status!="disconnected" else 3
