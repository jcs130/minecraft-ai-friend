"""Protocol 777 checks for an already authenticated QdCity on the disposable access Lab."""
import contextlib
import io
from pathlib import Path
import re
import struct
import sys
import threading
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from client import _readint, _varint


# Leave the initial tracking range, then return to the centre with the packet observer active.
TOWNS = ((1, -112, 85, "cyan_carpet"), (2, 112, 78, "iron_bars"), (0, 0, 71, "bamboo_mosaic"))


def _move(lab, coords):
    lab.send("tp QdCity " + coords)
    lab.wait("Teleported QdCity", 40)


def _single(lab, tag, region=""):
    lab.send("execute if entity @e[tag=" + tag + region + "]")
    line = lab.wait("Test (passed|failed)", 15)
    if not re.search(r"Test passed.*\b1\s*$", line):
        raise AssertionError(("expected one tracked body", tag))
    lab.send("data get entity @e[tag=" + tag + region + ",limit=1] UUID")
    line = lab.wait(r"has the following entity data: \[I;")
    words = re.search(r"\[I; (.*?)\]", line)[1].split(",")
    return uuid.UUID(bytes=b"".join(int(n).to_bytes(4, "big", signed=True) for n in words))


def _settled(lab, x, restart):
    for _ in range(60):
        lab.send("qdr status")
        line = lab.wait("P2 STATUS registered=", 15)
        if "townLife=true" not in line:
            raise AssertionError("enable town-life for the test Lab")
        lab.send(f"execute positioned {x} 71 18 if entity @e[tag=qd_resident,distance=..32]")
        residents = lab.wait("Test (passed|failed)", 15)
        lab.send(f"execute positioned {x} 71 18 if entity @e[tag=qd_worker,distance=..45]")
        shops = lab.wait("Test (passed|failed)", 15)
        if re.search(r"Test passed.*\b4\s*$", residents) and re.search(r"Test passed.*\b5\s*$", shops):
            if restart and "born=0" not in line:
                raise AssertionError("a resident was re-created on restart")
            return
        time.sleep(.4)
    raise TimeoutError(("expected 4 town residents and 5 artisans", x))


class _Window:
    """Observe only entity IDs and merchant window metadata. Never capture chat or credentials."""
    def __init__(self):
        self.entities = {}
        self.menu = None
        self.offers = threading.Event()
        self.result = threading.Event()
        self.guide = threading.Event()

    def accept(self, ident, packet):
        if ident == 0x8F:
            body = packet.read()
            if all(s.encode() in body for s in ("行旅手册", "任务指引", "好友簿")):
                self.guide.set()
        elif ident == 1:
            entity = _readint(packet)
            self.entities[uuid.UUID(bytes=packet.read(16))] = entity
        elif ident == 0x3C:
            self.menu = _readint(packet)
        elif ident == 0x35 and _readint(packet) == self.menu:
            self.count = _readint(packet)
            self.offers.set()
        elif ident in (0x12, 0x14) and _readint(packet) == self.menu:
            self.state = _readint(packet)
            if ident == 0x14 and struct.unpack(">h", packet.read(2))[0] == 2 and _readint(packet):
                self.result.set()

    def click(self, peer, body, sneak):
        for _ in range(80):
            if body in self.entities:
                break
            peer.check()
            time.sleep(.1)
        else:
            raise TimeoutError("missing client entity tracking")
        peer._send(0x2B, bytes([32 if sneak else 0]))
        peer._send(0x1A, _varint(self.entities[body]) + bytes([0, 0, int(sneak)]))

    def purchase(self, peer, body):
        self.offers.clear()
        self.result.clear()
        self.click(peer, body, False)
        try:
            if not self.offers.wait(6) or self.count < 1:
                raise AssertionError("expected merchant offers")
            peer._send(0x34, _varint(self.count - 1))
            if not self.result.wait(4):
                raise AssertionError("specialty unavailable")
            click = _varint(self.menu) + _varint(self.state) + struct.pack(">hBBBB", 2, 0, 1, 0, 0)
            peer._send(0x12, click)
        finally:
            if self.menu is not None:
                peer._send(0x13, _varint(self.menu))
                self.menu = None


@contextlib.contextmanager
def _observe(peer):
    window = _Window()
    receive = peer._receive

    def observe(ident, buf):
        if peer.phase == "play" and ident in (1, 0x3C, 0x35, 0x12, 0x14, 0x8F):
            window.accept(ident, io.BytesIO(buf.getvalue()[buf.tell():]))
        return receive(ident, buf)

    peer._receive = observe
    try:
        yield window
    finally:
        peer._receive = receive


def _trade(lab, peer, window, style, expected, count):
    tag = f"qd_worker_{style}_0"
    body = _single(lab, tag)
    lab.send(f"execute at @e[tag={tag},limit=1] run tp QdCity ~ ~ ~0.8")
    lab.wait("Teleported QdCity", 15)
    lab.send("give QdCity emerald 1")
    lab.wait("Gave 1 .*QdCity", 10)
    time.sleep(.5)
    window.purchase(peer, body)
    for _ in range(25):
        lab.send("trail status")
        line = lab.wait("FRONTIER homes=", 10)
        if f" tradeEvents={count} " in line:
            break
        time.sleep(.2)
    else:
        raise AssertionError(("missing successful trade", style))
    lab.send("data get entity QdCity Inventory")
    inv = lab.wait("QdCity has the following entity data:")
    stamp = f'"qidengfrontier:speciality": "{style}/0"'
    if inv.count(stamp) != 1 or f'id: "minecraft:{expected}"' not in inv or '"minecraft:emerald"' in inv:
        raise AssertionError(("wrong item or unspent emerald", style))
    print(f"PASS trade {style}/0, QdCity paid one emerald for {expected}", flush=True)


def _position(lab, wanted):
    for _ in range(50):
        lab.send("data get entity @e[tag=qd_resident_r01,limit=1] Pos")
        line = lab.wait(r"has the following entity data: \[")
        values = re.search(r"entity data: \[(.*?)\]", line)[1].split(",")
        x, y, z = (float(word.strip().rstrip("d")) for word in values)
        if abs(x - 4.5) < .5 and abs(y - 71) < .2 and int(z) == wanted:
            return round(z, 2)
        time.sleep(.4)
    raise AssertionError(("木槿 did not reach expected stop", wanted, x, y, z))


def _meet(lab, peer, window, body):
    lab.send("time set day")
    _move(lab, "3.5 71 6.5")
    day = _position(lab, 5)
    peer.command("qdr list")
    for text in ("灯河居民簿", "r01 木槿", "r05 归帆", "r12 槐安"):
        peer.wait(text)
    for _ in range(5):
        window.click(peer, body, True)
        try:
            peer.wait("木槿　初次见面", 2)
            break
        except TimeoutError:
            peer.check()
    else:
        raise AssertionError("expected a private greeting via empty-handed sneak click")
    peer._send(0x2B, b"\0")
    peer.command("qdr talk r01 work")
    peer.wait("木槿　我把晾好的薄荷")
    lab.send("time set night")
    night = _position(lab, 13)
    if _single(lab, "qd_resident_r01") != body:
        raise AssertionError("resident identity changed at dusk")
    print(f"PASS resident directory, sneak click, work topic, same 木槿 day Z={day} night Z={night}", flush=True)


def _verify(lab, peer, restart):
    if peer.name != "QdCity" or peer._lab is not lab or peer not in lab.peers:
        raise ValueError("use the logged-in QdCity access Peer from this Lab")
    peer._guard()
    peer.check()
    bodies = {}
    posts = {}
    lab.send("gamemode survival QdCity")
    lab.send("weather clear")
    lab.send("time set day")
    if not restart:
        lab.send("clear QdCity emerald")
        lab.send("trail status")
        events = int(re.search(r"tradeEvents=(\d+)", lab.wait("FRONTIER homes="))[1])
    try:
        with _observe(peer) as window:
            for i, (style, x, y, expected) in enumerate(TOWNS):
                _move(lab, f"{x + .5} {y} 18.5")
                _settled(lab, x, restart)
                time.sleep(1.2)  # Allow a full, separate 20-tick post assignment cycle.
                for role in ("qd_guide", "qd_watch"):
                    posts[style, role] = _single(lab, role, f",x={x},y={y},z=0,distance=..40")
                for n in range(style * 4 + 1, style * 4 + 5):
                    bodies[n] = _single(lab, f"qd_resident_r{n:02d}")
                if not restart:
                    _trade(lab, peer, window, style, expected, events + i + 1)
            if len(set(bodies.values())) != 12:
                raise AssertionError("repeated resident UUID")
            if len(set(posts.values())) != 6 or (restart and posts != lab._posts):
                raise AssertionError("guide or patrol identities inconsistent")
            lab._posts = posts
            _move(lab, "3.5 71 -0.5")
            time.sleep(.4)
            window.click(peer, posts[0, "qd_guide"], False)
            assert window.guide.wait(10), "guide did not open the handbook"
            print("PASS three guides and three golems, right-click opens town menu", flush=True)
            lab.send("qdr status")
            line = lab.wait("P2 STATUS registered=12 ")
            if f"townLife=true born={0 if restart else 12}" not in line:
                raise AssertionError("unexpected number of newly generated residents")
            if restart:
                if lab._life_bodies != bodies:
                    raise AssertionError("resident UUIDs changed after restart")
                peer.command("residents")
                peer.wait("灯河居民簿")
                peer.wait("r12 槐安")
                print("PASS 12 original resident UUIDs across three markets, born=0, /residents", flush=True)
            else:
                lab._life_bodies = bodies
                # Trade receipts are checked above. Leave this disposable fixture with empty hands.
                lab.send("clear QdCity")
                lab.send("data get entity QdCity Inventory")
                if not lab.wait("QdCity has the following entity data:").endswith("[]"):
                    raise AssertionError("expected empty inventory after trade checks")
                _meet(lab, peer, window, bodies[1])
                print("PASS 12 distinct residents, three successful vanilla merchant transactions", flush=True)
            peer.check()
    finally:
        lab.send("time set day")
        _move(lab, "0.5 71 0.5")


def check_life(lab, peer):
    _verify(lab, peer, False)


def check_life_restart(lab, peer):
    _verify(lab, peer, True)
