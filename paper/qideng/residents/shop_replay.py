"""Exercise generated shops over protocol 777 in a fresh, opt-in loopback world."""
from pathlib import Path
import re
import struct
import sys
import threading
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "frontier"))
from world import provision
from lab import Lab, build, options
from client import Client, _readint, _varint
from build import fetch
from voice.replay import SVC_NAME, SVC_SHA, SVC_URL

NAMES = ("沈穗 柳墨 陆川 江舟 温兰 千代 青岚 汐子 雪乃 枫太 艾妲 奥托 伊莎 鲁本 莉娅").split()
MARKERS = ("新米 松烟烛 青泥笔筒 荷叶 露华兰 浅葱色 竹片 潮间灯草 枫纹框 樱木门牌 铁花窗 熏肉 雕砖 风灯 白烛").split()


class Shopper(Client):
    """Keep only synthetic entity IDs and fixed response markers."""
    def __init__(self, port, name):
        super().__init__(port, name)
        self.entities = {}
        self.replies = []
        self.menu = None
        self.arrival = threading.Event()
        self.offer_ready = threading.Event()
        self.result_ready = threading.Event()

    def _receive(self, ident, buf):
        if self.phase == "play":
            if ident == 1:
                entity = _readint(buf)
                self.entities[uuid.UUID(bytes=buf.read(16))] = entity
            elif ident == 0x3C:
                self.menu = _readint(buf)
                self.arrival.set()
            elif ident == 0x35 and _readint(buf) == self.menu:
                self.offers = _readint(buf)
                self.offer_ready.set()
            elif ident in (0x12, 0x14) and _readint(buf) == self.menu:
                self.state = _readint(buf)
                if ident == 0x14 and struct.unpack(">h", buf.read(2))[0] == 2 and _readint(buf):
                    self.result_ready.set()
            elif ident == 0x7C:
                frame = buf.getvalue()
                if "店主正忙".encode() in frame or "对方正忙".encode() in frame:
                    self.replies.append((-1, "busy"))
                    self.arrival.set()
                for i, name in enumerate(NAMES):
                    if (name + "　").encode() in frame:
                        label = "hello" if "初次见面".encode() in frame else (
                            "work" if MARKERS[i].encode() in frame else "unexpected")
                        self.replies.append((i, label))
                        self.arrival.set()
        super()._receive(ident, buf)

    def click(self, entity, i, expected, buy=False):
        sneaking = expected != "trade"
        self.offer_ready.clear()
        self.result_ready.clear()
        # A freshly generated villager may be visible before its chunk begins ticking.
        for _ in range(16):
            self.arrival.clear()
            self._send(0x2B, bytes([32 if sneaking else 0]))
            # Main hand, relative hit at the villager's feet, secondary action flag.
            self._send(0x1A, _varint(entity) + bytes([0, 0, int(sneaking)]))
            if not self.arrival.wait(6):
                self.check()
                raise TimeoutError((i, expected))
            if not self.replies or self.replies[-1] != (-1, "busy"):
                break
            self.replies.pop()
            time.sleep(.5)
        else:
            raise AssertionError(("busy", i, expected))
        if not sneaking:
            if self.menu is None or not self.offer_ready.wait(2):
                raise AssertionError("ordinary interaction did not open a merchant")
            if buy:
                self._send(0x34, _varint(self.offers - 1))
                if not self.result_ready.wait(2):
                    raise AssertionError("specialty result missing")
                click = _varint(self.menu) + _varint(self.state) + struct.pack(">hBBBB", 2, 0, 1, 0, 0)
                self._send(0x12, click)
            self._send(0x13, _varint(self.menu))
            self.menu = None
        elif self.menu is not None or self.replies[-1] != (i, expected):
            raise AssertionError((i, expected, self.menu, self.replies[-1:]))


def visit(lab):
    players = [Shopper(lab.port, name).start() for name in ("QdCity", "QdOther")]
    lab.peers.extend(players)
    a, b = players
    lab.send("time set day")
    lab.send("gamemode creative @a")
    lab.send("qdvoice status")
    lab.wait("QDVOICE ready=false residents=true active=0")
    seen = set()
    for style, (x, y) in enumerate(((0, 71), (-112, 85), (112, 78))):
        lab.send(f"tp @a {x} {y} 22")
        lab.wait("Teleported", 35)
        for _ in range(50):
            lab.send("trail status")
            line = lab.wait("FRONTIER homes=", 15)
            if f"homes={5 * (style + 1)} " in line:
                break
            time.sleep(.5)
        else:
            raise TimeoutError("shops not registered")
        for job in range(5):
            i = 5 * style + job
            target = f"@e[tag=qd_worker_{style}_{job},limit=1]"
            lab.send(f"data get entity {target} UUID")
            line = lab.wait(r"has the following entity data: \[I;")
            words = re.search(r"\[I; (.*?)\]", line)[1].split(",")
            key = uuid.UUID(bytes=b"".join(int(n).to_bytes(4, "big", signed=True) for n in words))
            seen.add(key)
            lab.send(f"execute at {target} run tp @a ~ ~ ~0.8")
            lab.wait("Teleported", 15)
            time.sleep(.3)
            for _ in range(60):
                if key in a.entities and key in b.entities:
                    break
                time.sleep(.1)
            else:
                raise TimeoutError(("no entity tracking", i))
            a.click(a.entities[key], i, "hello")
            a.click(a.entities[key], i, "work")
            if job == 0:
                b.click(b.entities[key], i, "hello")
            buy = i == 14
            if buy:
                lab.send("gamemode survival QdCity")
                lab.send("give QdCity emerald 1")
                lab.wait("Gave 1 .*QdCity", 10)
            a.click(a.entities[key], i, "trade", buy)
            if len(a.replies) != (i + 1) * 2 or len(b.replies) != style + 1:
                raise AssertionError("duplicate or crossed reply")
        print("PASS private shop greetings, return visits and ordinary menus", style, flush=True)
    if len(seen) != 15:
        raise AssertionError("body IDs not distinct")
    for player in players:
        player.check()
    for _ in range(20):
        lab.send("trail status")
        if " tradeEvents=1 " in lab.wait("FRONTIER homes=15 "):
            break
        time.sleep(.2)
    else:
        raise AssertionError("expected one completed merchant transaction")
    lab.send("data get entity QdCity Inventory")
    inventory = lab.wait("QdCity has the following entity data:")
    expected = ('id: "minecraft:white_candle"', 'count: 1,', '"qidengfrontier:speciality": "2/4"')
    if inventory.count("Slot:") != 1 or not all(tag in inventory for tag in expected):
        raise AssertionError("expected the unique shop candle and consumed emerald")
    print("PASS 1 emerald exchanged for one stamped specialty via vanilla merchant UI")
    lab.send("qdr status")
    lab.wait("P2 STATUS registered=0 loaded=0 nearby=0 pending=0 lab=true shops=")
    print("PASS 15 distinct workers, 33 private messages, 15 unmodified menu opens")


if __name__ == "__main__":
    args = options()
    residents = build("residents", args.cache)
    svc = fetch(args.cache / SVC_NAME, SVC_URL, SVC_SHA)
    voice = build("voice", args.cache, [residents, svc])
    lab = provision(Lab(args, [residents, voice]), args)
    folder = lab.home / "plugins/QidengResidents"
    folder.mkdir()
    (folder / "config.yml").write_text("frontier-shops: true\n", "ascii")
    with lab.run():
        try:
            visit(lab)
        except (TimeoutError, AssertionError):
            lab.send("qdr status")
            lab.wait("P2 STATUS")
            raise
    lab.wait("P2 cancelling=0")
