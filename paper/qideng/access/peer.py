"""Protocol 777 fixture for a newly created core.it Lab only.

Call prepare(lab) before the first lab.run(). Inside that context, use
p = Peer(lab, "QdCity").start(), p.wait("注册"), p.register() and p.wait("成功").
A new Peer on the same Lab reuses that synthetic account's in-memory password.
Use assert_clean(lab) after shutdown. Never pass caller-supplied credentials.
"""
import gzip
from pathlib import Path
import queue
import re
import secrets
import string
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from client import Client
from lab import Lab


class _Accounts:
    def __init__(self, lab):
        self.home, self.port = lab.home, lab.port
        self.passwords = {}
        self.mismatches = {}

    def generate(self):
        while True:
            value = "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(22))
            if (any(c.isdigit() for c in value) and any(c.islower() for c in value)
                    and any(c.isupper() for c in value) and value not in self.values()):
                return value

    def values(self):
        return (*self.passwords.values(), *self.mismatches.values())


def _loopback(lab):
    if not isinstance(lab, Lab) or not lab.home.name.startswith("qd-"):
        raise ValueError("a fresh loopback Lab is required")
    lines = (lab.home / "server.properties").read_text("iso-8859-1").splitlines()
    config = dict(line.split("=", 1) for line in lines if "=" in line)
    required = {"server-ip": "127.0.0.1", "server-port": str(lab.port), "level-name": "lab",
                "online-mode": "false", "white-list": "true", "enable-rcon": "false", "enable-query": "false"}
    if not required.items() <= config.items():
        raise ValueError("unexpected test server configuration")


def prepare(lab):
    """Paper logs unsigned commands before Bukkit's command preprocessing event."""
    _loopback(lab)
    if hasattr(lab, "proc") or (lab.home / "logs").exists() or (lab.home / "lab/level.dat").exists():
        raise ValueError("prepare the new Lab before its first boot")
    with (lab.home / "spigot.yml").open("x", encoding="ascii") as out:
        out.write("commands:\n  log: false\n")
    lab._access_accounts = _Accounts(lab)


def _accounts(lab):
    state = getattr(lab, "_access_accounts", None)
    if not isinstance(state, _Accounts) or (state.home, state.port) != (lab.home, lab.port):
        raise ValueError("call prepare on this Lab before first boot")
    return state


def assert_clean(lab):
    """Check this fixture's own current and rotated Paper logs, without printing content."""
    state = _accounts(lab)
    if lab.proc.poll() is None:
        raise RuntimeError("stop this Lab before checking logs")
    logs = lab.home / "logs"
    if not (logs / "latest.log").is_file():
        raise AssertionError("missing Paper log")
    for path in (*logs.glob("*.log"), *logs.glob("*.log.gz")):
        with (gzip.open if path.suffix == ".gz" else open)(path, "rb") as stream:
            for line in stream:
                if any(value.encode("ascii") in line for value in state.values()):
                    raise AssertionError("test password found in local Paper log")


_LAB_USERS = ("QdCity", "QdOther", "QdLongAccount_01")


class Peer(Client):
    def __init__(self, lab, name="QdCity"):
        if name not in _LAB_USERS:
            raise ValueError("expected a fixed synthetic Lab identity")
        self._accounts = _accounts(lab)
        self._lab = lab
        self._events = queue.Queue(maxsize=64)
        self._kicked = False
        super().__init__(lab.port, name)

    def _guard(self):
        lab = self._lab
        _loopback(lab)
        if (_accounts(lab) is not self._accounts or not hasattr(lab, "proc") or lab.proc.poll() is not None
                or self.port != lab.port or self.name not in _LAB_USERS):
            raise RuntimeError("no matching live loopback Lab")
        # Spigot rewrites this file on startup. Check the effective commands section.
        config = (lab.home / "spigot.yml").read_text("utf-8")
        sections = re.findall(r"^commands: *\n((?:  [^\n]*\n?)+)", config, re.M)
        if len(sections) != 1 or re.findall(r"^  log: (.*)$", sections[0], re.M) != ["false"]:
            raise RuntimeError("command logging must be disabled before startup")
        if self._sock is not None and self._sock.getpeername() != ("127.0.0.1", lab.port):
            raise RuntimeError("refusing a non-Lab connection")

    def start(self, timeout=40):
        self._guard()
        try:
            super().start(timeout)
        except RuntimeError:
            if not self._kicked:
                raise RuntimeError("synthetic player could not join") from None
            # A login/configuration kick can arrive before the first play position.
        self._lab.peers.append(self)
        return self

    def reconnect(self):
        self.close()
        if self in self._lab.peers:
            self._lab.peers.remove(self)
        return Peer(self._lab, self.name).start()

    def _receive(self, ident, buf):
        kick = (self.phase, ident) in (("login", 0), ("configuration", 2), ("play", 0x20))
        if not kick and (self.phase, ident) != ("play", 0x7C):
            return super()._receive(ident, buf)
        # Match fixed text markers inside protocol components. Never expose packet dumps.
        frame = buf.getvalue()
        for value in self._accounts.values():
            frame = frame.replace(value.encode("ascii"), b"[redacted]")
        self._events.put_nowait((kick, frame.decode("utf-8", errors="replace")))
        if kick:
            self._kicked = True
            raise ConnectionError("synthetic player kicked")

    def _wait(self, marker, kick, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            try:
                kind, text = self._events.get(timeout=max(0, end - time.monotonic()))
            except queue.Empty:
                break
            if kind == kick and (marker in text if isinstance(marker, str) else marker.search(text)):
                return True
            if kind:
                raise AssertionError("unexpected kick or kick reason")
        raise TimeoutError("expected kick" if kick else "expected system message")

    def wait(self, marker, seconds=10):
        """Match a literal substring or a compiled text regex, consuming earlier messages."""
        return self._wait(marker, False, seconds)

    def wait_kick(self, marker="", seconds=10):
        return self._wait(marker, True, seconds)

    def command(self, command):
        if re.match(r"/*(?:[\w.-]+:)?(?:login|register|l|reg)(?:\s|$)", command.strip(), re.I):
            raise ValueError("use the no-password-argument login or register method")
        self._guard()
        super().command(command)

    def _auth(self, action, mismatch):
        if type(mismatch) is not bool:
            raise TypeError("mismatch must be a boolean")
        self.check()
        self._guard()
        state = self._accounts
        if self.name not in state.passwords:
            state.passwords[self.name] = state.generate()
        first = last = state.passwords[self.name]
        if mismatch:
            key = self.name, action
            if key in state.mismatches:
                raise ValueError("only one mismatch per synthetic account and action")
            last = state.mismatches[key] = state.generate()
        try:
            super().command(f"register {first} {last}" if action == "register" else f"login {last}")
        except Exception:
            raise RuntimeError("could not send synthetic authentication command") from None

    def register(self, *, mismatch=False):
        self._auth("register", mismatch)

    def login(self, *, mismatch=False):
        self._auth("login", mismatch)
