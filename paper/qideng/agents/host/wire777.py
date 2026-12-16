"""Java Edition 26.3. Only a provisioned, currently reserved local seat.

Framing and teleport acknowledgement follow the Qideng core/it peer. This is
a runtime, not a login probe. No remote address, raw command or data packet
is selectable by the caller of the action API.
"""
from __future__ import annotations

import io
import json
import os
from pathlib import Path
import queue
import re
import socket
import struct
import threading
import time
import uuid
import zlib

LOOPBACK = "127.0.0.1"
CHANNEL = "qideng:agent"
MAX_FRAME = 2 ** 21 - 1
MAX_EXPANDED = 2 ** 23
SESSION_FIELDS = ("serverId", "bootId", "actorId", "account", "bodyUuid", "generation", "leaseId")


def epoch():
    return time.time_ns() // 1_000_000


def vi(n):
    if type(n) is not int or not 0 <= n <= 0x7fffffff:
        raise ValueError("invalid nonnegative varint")
    buf = bytearray()
    while n > 127:
        buf.append((n & 127) | 128)
        n >>= 7
    return bytes((*buf, n))


def string(s):
    raw = s.encode("utf-8")
    return vi(len(raw)) + raw


def num(buf):
    v = 0
    for i in range(5):
        x = buf.read(1)
        if not x:
            raise EOFError("connection closed")
        v |= (x[0] & 127) << (i*7)
        if not x[0] & 128:
            if v > 0x7fffffff:
                raise ValueError("out of range")
            return v
    raise ValueError("bad integer")


def expand(data):
    frame = io.BytesIO(data)
    n = num(frame)
    if n == 0:
        return frame
    if n > MAX_EXPANDED:
        raise ValueError("oversize")
    d = zlib.decompressobj()
    raw = d.decompress(frame.read(), n + 1)
    if len(raw) != n or not d.eof or d.unused_data:
        raise ValueError("invalid compressed data")
    return io.BytesIO(raw)


def read_json(path):
    if path.is_symlink() or path.stat().st_size > 4096:
        raise ValueError("invalid seat file")
    return json.loads(path.read_bytes())


class LocalPlayer:
    def __init__(self, directory, realm, actor, account, body):
        if not all(re.fullmatch(r"[a-z][a-z0-9_-]{1,39}", s) for s in (realm, actor)):
            raise ValueError("bad role")
        if not re.fullmatch(r"[a-zA-Z0-9_]{1,16}", account) or str(uuid.UUID(body)) != body:
            raise ValueError("bad player")
        self.directory = Path(directory).resolve(strict=True)
        self.expected = dict(serverId=realm, actorId=actor, account=account, bodyUuid=body)
        self.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.socket.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.socket.settimeout(6)
        self.token = str(uuid.uuid4())
        self.stop = threading.Event()
        self.loaded = threading.Event()
        self.logged = threading.Event()
        self.lock = threading.Lock()
        self.dialog = threading.Lock()
        self.tick = threading.Condition()
        self.moving = False
        self.clock = None
        self.results = queue.Queue(maxsize=12)
        self.thread = None
        self.compression = None
        self.last = 0.0
        self.pose = (0.0,) * 5
        self.corrections = 0
        self.window = None
        self.state_id = 0
        self.changes = 0
        self.menu_epoch = 0
        self.respawns = 0
        self.last_ack = 0
        self.phase = "offline"
        self.session = None
        self.failure = ""
        self.sequence = 0
        self.last_packet = 0.0
        self.block_counter = 0
        self._lock_file = None
        self.spawn_ack = True

    def _claim(self,path):
        # A crashed process releases the OS lock. Keep the inode, including on POSIX.
        if path.is_symlink():
            raise ValueError("untrusted reservation file")
        f=path.open("a+b")
        try:
            f.seek(0)
            if os.name=="nt":
                import msvcrt
                msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(f.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:
            f.close()
            raise RuntimeError("seat unavailable") from None
        self._lock_file=f

    def _reserve(self):
        d = self.directory
        active = read_json(d / "active.json")
        if (active.get("schemaVersion") != 1 or active.get("realm") != self.expected["serverId"]
                or active.get("protocol") != 777 or not 1024 <= active["port"] <= 65535):
            raise ValueError("wrong realm or protocol")
        self.expected["bootId"] = str(uuid.UUID(active["bootId"]))
        self.socket.bind((LOOPBACK, 0))
        a = self.expected["actorId"]
        path = d / (a + ".reserve")
        result = d / f"{a}.{self.token}.result"
        body = {**self.expected, "realm":active["realm"], "requestId":self.token,
                "port":self.socket.getsockname()[1], "issuedAt":epoch()}
        self._claim(d/(a+".opening"))
        if path.exists():
            old=read_json(path)
            if (old.get("actorId")!=a or old.get("bodyUuid")!=self.expected["bodyUuid"]
                    or (old.get("bootId")==active["bootId"] and old.get("issuedAt",epoch())+15500>epoch())):
                raise RuntimeError("seat unavailable")
        tmp=d/f"{a}.{self.token}.opening.tmp"
        made=False
        try:
            with tmp.open("x",encoding="utf-8") as f:
                f.write(json.dumps(body))
            tmp.replace(path)
            made=True
            end = time.monotonic() + 8
            while time.monotonic() < end:
                if result.exists():
                    response = read_json(result)
                    if response.get("requestId") != self.token or any(
                        response.get(k) != self.expected[k] for k in ("bootId", "bodyUuid")
                    ):
                        raise ValueError("mismatched seat")
                    if response.get("status") != "reserved" or response.get("expiresAt",0) <= epoch():
                        raise RuntimeError("seat unavailable")
                    return active["port"]
                time.sleep(.05)
            raise TimeoutError("no current reservation")
        finally:
            tmp.unlink(missing_ok=True)
            if made and path.exists() and read_json(path).get("requestId")==self.token:
                path.unlink()
            result.unlink(missing_ok=True)

    def connect(self, credential=None, *, before_auth=None):
        if self.phase != "offline" or self.stop.is_set():
            raise RuntimeError("new session required")
        try:
            port = self._reserve()
            self.socket.connect((LOOPBACK, port))
            self.socket.settimeout(None)
            self.phase = "login"
            self.thread = threading.Thread(target=self._rx, name="qideng-777", daemon=True)
            self.thread.start()
            self._packet(0, vi(777) + string(LOOPBACK) + struct.pack(">HB",port,2))
            self._packet(0, string(self.expected["account"]) + uuid.UUID(self.expected["bodyUuid"]).bytes)
            if not self.loaded.wait(30) or self.stop.is_set():
                raise ConnectionError(self.failure or "world not ready")
            self.clock=threading.Thread(target=self._ticks, name="qideng-client-tick", daemon=True)
            self.clock.start()
            self._payload("minecraft:register",CHANNEL.encode())
            if before_auth is not None:
                before_auth(self)
            if credential is not None:
                # Only a dedicated local operator file may supply a returning account's password.
                if not re.fullmatch(r"[\x21-\x7e]{8,64}", credential):
                    raise ValueError("invalid local credential file")
                self._packet(7,string("login "+credential))
                credential = None
            end = time.monotonic() + 12
            while time.monotonic() < end:
                try:
                    row = self._query("hello", False, .75)
                    if row["type"] != "session" or not all(row.get(k)==v for k,v in self.expected.items()):
                        raise ConnectionError("wrong server seat")
                    if str(uuid.UUID(row["leaseId"]))!=row["leaseId"] or type(row["generation"]) is not int or row["generation"]<=0:
                        raise ValueError("bad lease")
                    self.session = {k:row[k] for k in SESSION_FIELDS}
                    return self
                except TimeoutError:
                    continue
            raise TimeoutError("authenticated session required")
        except BaseException:
            self.close()
            raise

    def close(self):
        self.stop.set()
        try:
            self.socket.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.socket.close()
        if self.thread is not None and self.thread != threading.current_thread():
            self.thread.join(2)

        if self.clock is not None and self.clock != threading.current_thread():
            self.clock.join(1)
        if self._lock_file is not None:
            self._lock_file.close()
            self._lock_file=None

    def _ticks(self):
        # Protocol 777 accepts one position update per actual client tick.
        while not self.stop.wait(.05):
            with self.tick:
                try:
                    self._packet(0x0d)
                except (ConnectionError,OSError):
                    self.stop.set()
                    return
                self.moving=False
                self.tick.notify_all()

    def _packet(self, ident, payload=b""):
        if self.phase=="play" and ident in (0x1e,0x1f):
            with self.tick:
                if not self.tick.wait_for(lambda: not self.moving, .35):
                    raise ConnectionError("client tick unavailable")
                self._write(ident,payload)
                self.moving=True
                return
        self._write(ident,payload)

    def _write(self, ident, payload):
        raw = vi(ident) + payload
        if self.compression is not None:
            raw = (vi(len(raw)) + zlib.compress(raw)) if len(raw)>=self.compression else (b"\0"+raw)
        with self.lock:
            if self.stop.is_set():
                raise ConnectionError("detached")
            self.socket.sendall(vi(len(raw))+raw)

    def _payload(self, channel, raw):
        self._packet(0x16, string(channel)+raw)

    def _rx(self):
        try:
            with self.socket.makefile("rb") as f:
                while not self.stop.is_set():
                    n = num(f)
                    if not 0 < n <= MAX_FRAME:
                        raise ConnectionError("too large")
                    raw = f.read(n)
                    if len(raw)!=n:
                        raise EOFError()
                    buf = expand(raw) if self.compression is not None else io.BytesIO(raw)
                    self._accept(num(buf),buf)
                    self.last_packet = time.monotonic()
        except Exception as e:
            self.failure = "disconnected in "+self.phase+" ("+type(e).__name__+")"
        finally:
            self.stop.set()
            self.loaded.set()
            self.socket.close()

    def _ack_position(self,token):
        self._packet(0,vi(token)+struct.pack(">dddff",*self.pose))
        if self.spawn_ack:
            self._packet(0x2c)
            self.spawn_ack=False
            self.loaded.set()

    def _accept(self, pid, buf):
        if (self.phase,pid) in {("login",0),("configuration",2),("play",0x20)}:
            raise ConnectionError("server closed")
        if self.phase=="login":
            if pid==1:
                raise ConnectionError("expected QidengAccess")
            if pid==3:
                self.compression=num(buf)
            if pid==2:
                who=str(uuid.UUID(bytes=buf.read(16)))
                if self.expected["bodyUuid"]!=who or buf.read(num(buf)).decode()!=self.expected["account"]:
                    raise ConnectionError("wrong authentication result")
                self._packet(3)
                self.phase="configuration"
                self._packet(0,string("zh_cn")+bytes([4,0,1,127,1,0,0,0]))
            if pid==4:
                self._packet(2,vi(num(buf))+b"\0")
            return
        if self.phase=="configuration":
            if pid==0x0f:
                self._packet(7,b"\0")
            elif pid==3:
                self._packet(3)
                self.phase="play"
            elif pid in (4,5):
                self._packet(pid,buf.read())
            return
        if pid==0x49:
            token=num(buf)
            x,y,z,yaw,pitch,mask=struct.unpack(">ddd24xffI",buf.read())
            self.pose=tuple(v+(self.pose[i] if mask & (1<<i) else 0) for i,v in enumerate((x,y,z,yaw,pitch)))
            self.corrections += 1
            # On 26.3 a position ACK is itself a movement check. A loopback ACK
            # in the login tick races Paper's first tick origin. No chunk batch
            # is guaranteed until this reply. Pace only the initial handshake.
            if not self.loaded.is_set() and self.stop.wait(.15):
                return
            self._ack_position(token)
        elif pid==0x0b:
            self._packet(0x0b,struct.pack(">f",5.0))
        elif pid==0x2d:
            self._packet(0x1c,buf.read())
        elif pid==0x3e:
            self._packet(0x2d,buf.read())
        elif pid==0x18:
            if buf.read(num(buf))==CHANNEL.encode():
                self.results.put_nowait(json.loads(buf.read(30001)))
        elif pid==0x54:
            self.corrections+=1
            self.respawns+=1
            self.spawn_ack=True
            self.menu_epoch+=1
            self.window=None
            self.state_id=0
        else:
            self._window(pid,buf)

    def _window(self,pid,buf):
        if pid==0x3c:
            self.window=num(buf)
            self.menu_epoch+=1
            self.state_id=0
        elif pid==0x11:
            wid=num(buf)
            if wid==self.window:
                self.closed_menu()
        elif pid in (0x12,0x14):
            wid,state=num(buf),num(buf)
            if wid==(self.window or 0):
                self.state_id=state
                self.changes+=1
        elif pid==0x04:
            self.last_ack=max(self.last_ack,num(buf))

    def closed_menu(self):
        self.window=None
        self.menu_epoch+=1
        self.state_id=0

    def next_block(self):
        self.block_counter+=1
        return vi(self.block_counter)

    def _query(self,op,detail,timeout,*,intent=None):
        with self.dialog:
            if self.stop.is_set():
                raise ConnectionError(self.failure or "detached")
            delay = self.last + .095 - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            rid=str(uuid.uuid4())
            q=dict(schemaVersion=1,op=op,reservation=self.token,detail=bool(detail),requestId=rid)
            if op=="chatIntent" and intent is not None:
                q.update({k:intent[k] for k in ("operationId","listenerUuid","digest","replyTo","expiresAt","worldKey","worldUuid")})
            if self.session is not None:
                q.update({k:self.session[k] for k in ("generation","leaseId")})
            self.last=time.monotonic()
            self._payload(CHANNEL,json.dumps(q, separators=(",",":")).encode())
            end=self.last+timeout
            while time.monotonic()<end:
                try:
                    row=self.results.get(timeout=min(.25,max(.005,end-time.monotonic())))
                except queue.Empty:
                    if self.stop.is_set():
                        raise ConnectionError(self.failure or "detached")
                    continue
                if row.get("requestId")!=rid:
                    continue
                if (row.get("schemaVersion")!=1 or row["sequence"]<=self.sequence or
                        abs(epoch()-row["sampledAt"])>2500 or self.session and
                        any(row.get(k)!=v for k,v in self.session.items())):
                    raise ValueError("stale snapshot")
                self.sequence=row["sequence"]
                return row
            raise TimeoutError("no authoritative response")

    def listen(self):
        if self.session is None:
            raise ConnectionError("not authenticated")
        row=self._query("listen",False,2)
        if row["type"]!="snapshot" or not row.get("worldKey") or not row.get("worldUuid"):
            raise ValueError("unknown dimension")
        return row

    def read(self, detail=True):
        if self.session is None:
            raise ConnectionError("not authenticated")
        row=self._query("read",detail,2)
        if row["type"]!="snapshot" or not row.get("worldKey") or not row.get("worldUuid"):
            raise ValueError("unknown dimension")
        return row
