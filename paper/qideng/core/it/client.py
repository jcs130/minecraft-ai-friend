"""Local Paper integration fixture. Java Edition 26.3, protocol 777.

Only for a fresh offline-mode loopback test server. This is a stationary
protocol peer, not a graphical client or an authenticated Microsoft account.
"""
import hashlib
import io
import re
import socket
import struct
import threading
import uuid
import zlib


def _varint(n):
    if not 0 <= n < 2**31:
        raise ValueError("expected a nonnegative VarInt")
    data = bytearray()
    while n >= 128:
        data.append(128 | (n & 127))
        n >>= 7
    data.append(n)
    return bytes(data)


def _string(value):
    data = value.encode("utf-8")
    return _varint(len(data)) + data


def _readint(stream):
    n = 0
    for shift in range(0, 35, 7):
        b = stream.read(1)
        if not b:
            raise EOFError("peer closed connection")
        n |= (b[0] & 127) << shift
        if b[0] < 128:
            return n
    raise ValueError("invalid VarInt")


class Client:
    def __init__(self, port, name):
        if not re.fullmatch(r"[A-Za-z0-9_]{1,16}", name):
            raise ValueError("invalid synthetic player name")
        self.port = port
        self.name = name
        digest = hashlib.md5(f"OfflinePlayer:{name}".encode(), usedforsecurity=False)
        self.uuid = uuid.UUID(bytes=digest.digest(), version=3)
        self.pose = (0.0,) * 5  # x, y, z, yaw, pitch
        self.phase = "login"
        self.error = None
        self._threshold = None
        self._ready = threading.Event()
        self._closing = threading.Event()
        self._tx = threading.Lock()
        self._reader = threading.Thread(target=self._run, name=name, daemon=True)
        self._sock = None

    def start(self, timeout=40):
        if self._sock is not None or self._closing.is_set():
            raise RuntimeError("create a new Client for each session")
        self._sock = socket.create_connection(("127.0.0.1", self.port), timeout)
        self._sock.settimeout(None)
        self._reader.start()
        try:
            if not self._ready.wait(timeout):
                raise TimeoutError(f"{self.name}: timeout in {self.phase}")
            self.check()
            return self
        except BaseException:
            self.close()
            raise

    def check(self):
        if self.error is not None:
            raise RuntimeError(f"{self.name} ({self.phase}): {self.error}") from self.error
        if self._closing.is_set() or not self._ready.is_set():
            raise RuntimeError(f"{self.name} is not connected")

    def close(self):
        self._closing.set()
        if self._sock is not None:
            try:
                self._sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self._sock.close()
            self._reader.join(timeout=2)

    def command(self, command):
        """Send an unsigned command. Assert its effect separately on the server."""
        self.check()
        self._send(0x07, _string(command.removeprefix("/")))

    def _send(self, packet_id, payload=b""):
        data = _varint(packet_id) + payload
        if self._threshold is not None:
            if len(data) >= self._threshold:
                data = _varint(len(data)) + zlib.compress(data)
            else:
                data = b"\0" + data
        with self._tx:
            self._sock.sendall(_varint(len(data)) + data)

    def _run(self):
        try:
            self._send(0, _varint(777) + _string("127.0.0.1") + struct.pack(">HB", self.port, 2))
            self._send(0, _string(self.name) + self.uuid.bytes)
            with self._sock.makefile("rb") as source:
                while not self._closing.is_set():
                    size = _readint(source)
                    if not 0 < size < 2**21:
                        raise ValueError("bad frame length")
                    data = source.read(size)
                    if len(data) != size:
                        raise EOFError("short frame")
                    buf = io.BytesIO(data)
                    if self._threshold is not None:
                        length = _readint(buf)
                        if length:
                            if length > 2**23:
                                raise ValueError("oversized packet")
                            decoder = zlib.decompressobj()
                            data = decoder.decompress(buf.read(), length + 1)
                            if len(data) != length or not decoder.eof:
                                raise ValueError("bad compression length")
                            buf = io.BytesIO(data)
                    self._receive(_readint(buf), buf)
        except Exception as exc:
            if not self._closing.is_set():
                self.error = exc
                self._ready.set()
        finally:
            self._sock.close()

    def _receive(self, ident, buf):
        if (self.phase, ident) in (("login", 0), ("configuration", 2), ("play", 0x20)):
            raise ConnectionError(f"disconnect: {buf.read(256)!r}")
        if self.phase == "login":
            if ident == 1:
                raise ConnectionError("expected isolated offline-mode server")
            if ident == 3:
                self._threshold = _readint(buf)
            elif ident == 2:
                self._send(3)  # login acknowledged
                self.phase = "configuration"
                self._send(0, _string("en_us") + bytes([3, 0, 1, 127, 1, 0, 0, 0]))
            elif ident == 4:
                self._send(2, _varint(_readint(buf)) + b"\0")  # no custom query data
        elif self.phase == "configuration":
            if ident == 0x0F:
                self._send(7, b"\0")  # request full registry data
            elif ident == 3:
                self._send(3)
                self.phase = "play"
            elif ident in (4, 5):
                self._send(ident, buf.read())  # keepalive, ping
        elif ident == 0x49:  # player position
            teleport = _readint(buf)
            # 26.3 confirmation includes the resolved pose, not the velocity.
            x, y, z, yaw, pitch, flags = struct.unpack(">ddd24xffI", buf.read())
            self.pose = tuple(value + (self.pose[i] if flags & (1 << i) else 0.0)
                              for i, value in enumerate((x, y, z, yaw, pitch)))
            # The first loopback acknowledgement may arrive in the login tick,
            # before Paper has sampled the spawn position for movement checks.
            # Leave the pose and token intact. Later teleports stay immediate.
            if not self._ready.is_set() and self._closing.wait(0.15):
                return
            self._send(0, _varint(teleport) + struct.pack(">dddff", *self.pose))
            if not self._ready.is_set():
                self._send(0x2C)  # player loaded
                self._ready.set()
        elif ident == 0x0B:
            self._send(0x0B, struct.pack(">f", 8.0))  # chunk batch received
        elif ident == 0x2D:
            self._send(0x1C, buf.read())  # keepalive
        elif ident == 0x3E:
            self._send(0x2D, buf.read())  # pong
