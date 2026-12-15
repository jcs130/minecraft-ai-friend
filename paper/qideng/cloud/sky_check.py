"""Cross-dimension protocol 777 checks, exclusively for commons.replay's disposable access Lab."""
from contextlib import contextmanager
import io
import math
from pathlib import Path
import queue
import re
import struct
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "commons"))
from checks import _inventory, _position, _watch
from client import _readint, _string, _varint

HOME = "minecraft:overworld"
SKY = "qideng:sky"
DEPARTURE = (.5, 71., 22.5)  # distinct from /spawn, on the village approach
SPAWN = (.5, 71., .5)
BRIDGE = (.5, 97., 104.5)
PLAZA = (.5, 97., 10.5)
PACK_URL = (r"https://raw\.githubusercontent\.com/jcs130/minecraft-ai-friend/"
            r"[0-9a-f]{40}/paper/qideng/cloud/release/qideng-sky-26\.3\.zip")
PACK_SHA1 = "a3623656f7939f96d799d6b88cc09b34ab21355b"


def _chunk(pose):
    return math.floor(pose[0]) >> 4, math.floor(pose[2]) >> 4


def _require(lab, clause):
    lab.send("execute " + clause)
    line = lab.wait("Test passed|Test failed|Unknown dimension|position is not loaded", 12)
    if "Test passed" not in line:
        raise AssertionError(clause)
    return line


def _where(lab, dimension, pos):
    x, y, z = pos
    _require(lab, f"at QdCity if dimension {dimension}")
    _require(lab, f"in {dimension} positioned {x} {y} {z} if entity @a[name=QdCity,distance=..0.25]")
    if dimension == SKY:
        floor = "smooth_quartz" if pos == BRIDGE else "cracked_stone_bricks"
        _require(lab, f"in {SKY} if block 0 96 {math.floor(z)} {floor}")
    else:
        _require(lab, f"in {dimension} unless block {math.floor(x)} {math.floor(y)-1} {math.floor(z)} air")


class _Travel:
    """Keep dimension, positions, chunk coordinates, sky entity IDs and the protection marker."""
    def __init__(self, p, world):
        self.p = p
        self.receive_original = p._receive
        self.send_original = p._send
        self.world = world
        self.epoch = self.loaded = self.denials = 0
        self.positions = []
        self.chunks = set()
        self.entities = {}
        self.ack = None
        self.packs = queue.Queue()
        self.tea_dialogs = 0
        self.court_dialogs = 0
        self.forge_dialogs = 0
        self.next_command = time.monotonic() + 1.25

    def send(self, ident, payload=b""):
        # Paper charges 20 ticks per command. Pace only outgoing commands, never protocol replies.
        if self.p.phase == "play" and ident == 0x07:
            time.sleep(max(0, self.next_command - time.monotonic()))
            self.p.check()
            self.next_command = time.monotonic() + 1.25
        self.send_original(ident, payload)
        if self.p.phase == "play" and ident == 0:  # AcceptTeleportation includes resolved pose in 26.3
            buf = io.BytesIO(payload)
            self.ack = _readint(buf), struct.unpack(">dddff", buf.read())

    def receive(self, ident, buf):
        if self.p.phase != "play":
            return self.receive_original(ident, buf)
        if ident == 0x54:  # Respawn / CommonPlayerSpawnInfo
            data = io.BytesIO(buf.getvalue()[buf.tell():])
            _readint(data)  # registered DimensionType id, not the level key
            length = _readint(data)
            if not 1 <= length <= 256:
                raise ValueError("invalid dimension key length")
            self.world = data.read(length).decode("ascii")
            self.epoch += 1
            self.chunks.clear()
            self.entities.clear()
        elif ident == 0x01 and self.world == SKY:  # AddEntity, client-visible numeric ID and UUID
            data = io.BytesIO(buf.getvalue()[buf.tell():])
            number = _readint(data)
            self.entities[data.read(16)] = number
        elif ident == 0x2E:  # LevelChunkWithLight
            self.chunks.add(struct.unpack_from(">ii", buf.getvalue(), buf.tell()))
        elif ident == 0x49:
            teleport = _readint(io.BytesIO(buf.getvalue()[buf.tell():]))
            self.ack = None
        elif ident in (0x51, 0x52):  # ResourcePackPop / ResourcePackPush, play phase
            self.packs.put((ident, io.BytesIO(buf.getvalue()[buf.tell():])))
        elif ident == 0x8F and self.world == SKY:  # ClientboundShowDialog, not system chat
            if all(s.encode() in buf.getvalue() for s in ("苏璃", "想问什么？", "打开茶点", "稍后再来")):
                self.tea_dialogs += 1
            elif all(s.encode() in buf.getvalue() for s in ("东斗技场", "重剑猛攻傀儡")):
                self.court_dialogs += 1
            elif all(s.encode() in buf.getvalue() for s in ("巴顿工坊", "重剑")):
                self.forge_dialogs += 1
        elif ident in (0x59, 0x7C) and "浮空岛已保护".encode() in buf.getvalue():
            self.denials += 1
        self.receive_original(ident, buf)  # preserve the base peer's keepalive, chunk batch and pose replies
        if ident == 0x49:
            if self.ack is None or self.ack[0] != teleport or self.ack[1][:3] != self.p.pose[:3]:
                raise AssertionError("missing or incorrect teleport confirmation")
            self.positions.append((self.epoch, self.ack[1]))
        if self.loaded < self.epoch and self.positions:
            epoch, pose = self.positions[-1]
            if epoch == self.epoch and _chunk(pose) in self.chunks:
                self.p._send(0x2C)  # PlayerLoaded once per respawn, without resetting login readiness
                self.loaded = epoch

    def arrive(self, lab, command, dimension, pos, yaw=None):
        generation, count = self.epoch, len(self.positions)
        crossing = self.world != dimension
        if command:
            self.p.command(command)
        else:
            lab.send("execute in minecraft:overworld run tp QdCity 0.5 71 22.5 0 0")
            lab.wait("Teleported QdCity", 35)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            self.p.check()
            if len(self.positions) > count:
                epoch, pose = self.positions[-1]
                if (epoch == self.epoch == self.loaded and self.world == dimension
                        and (epoch > generation) == crossing and (pos is None or math.dist(pose[:3], pos) < .1)
                        and (not command or _chunk(pose) in self.chunks)):
                    if yaw is not None and abs((pose[3] - yaw + 180) % 360 - 180) > .1:
                        raise AssertionError(("wrong arrival yaw", pose[3]))
                    _where(lab, dimension, pos or pose[:3])
                    if command == "sky":
                        self.p.wait("浮空岛 · 南引桥" if pos == BRIDGE else "浮空岛 · 星泉广场")
                    elif command == "sky back":
                        self.p.wait("已返回登岛前的位置")
                    elif command == "spawn":
                        self.p.wait("驿站抵达 · 云津里")
                    print("PASS", command or "departure", dimension, pose[:3], "yaw", pose[3],
                          "loaded epoch", epoch, "chunk", _chunk(pose), flush=True)
                    return
            time.sleep(.05)
        raise TimeoutError((command, dimension, self.world, self.epoch, self.loaded,
                            self.positions[-1:], pos is not None and _chunk(pos) in self.chunks))


@contextmanager
def _observe(lab, p, world=HOME):
    with _watch(lab, p) as packet:
        if world == SKY:
            # The caller issued /sky before installing this observer. The base peer has
            # acknowledged the position but only sends PlayerLoaded at initial login.
            for _ in range(600):
                p.check()
                if math.dist(p.pose[:3], PLAZA) < .1:
                    break
                time.sleep(.05)
            _where(lab, SKY, PLAZA)
            p._send(0x2C)
        else:
            _require(lab, "at QdCity if dimension minecraft:overworld")
        _require(lab, "if entity @a[name=QdCity,gamemode=survival]")
        wire = _Travel(p, world)
        p._send, p._receive = wire.send, wire.receive
        try:
            yield wire, packet
        finally:
            p._receive, p._send = wire.receive_original, wire.send_original


def _denied(wire, previous):
    for _ in range(50):
        if wire.denials > previous:
            return
        wire.p.check()
        time.sleep(.05)
    raise AssertionError("missing 浮空岛已保护 feedback")


def _protection(lab, wire, packet):
    p = wire.p
    # One air cell above the existing bridge. Never replace bridge blocks or the cloud compass.
    _require(lab, f"in {SKY} if block 0 96 103 smooth_quartz")
    _require(lab, f"in {SKY} if block 0 97 103 air")
    inventory = _inventory(lab)
    slot = next((i for i in range(8) if f"Slot: {i}b" not in inventory), None)
    if slot is None:
        raise AssertionError("test needs a free non-compass hotbar slot")
    try:
        lab.send(f"execute in {SKY} run setblock 0 97 103 torch keep")
        _require(lab, f"in {SKY} if block 0 97 103 torch")
        lab.send(f"item replace entity QdCity hotbar.{slot} with minecraft:bricks 2")
        _require(lab, f"if items entity QdCity hotbar.{slot} minecraft:bricks")
        p._send(0x36, struct.pack(">h", slot))
        previous = wire.denials
        p._send(0x29, b"\0" + _position(0, 97, 103) + b"\3" + _varint(71))
        packet(0x04, 71)
        _denied(wire, previous)
        _require(lab, f"in {SKY} if block 0 97 103 torch")
        lab.send(f"execute in {SKY} run setblock 0 97 103 air")
        _require(lab, f"in {SKY} if block 0 97 103 air")
        time.sleep(1.2)
        previous = wire.denials
        hit = _position(0, 96, 103) + struct.pack(">Bfff??", 1, .5, 1., .5, False, False)
        p._send(0x42, b"\0" + hit + _varint(72))
        packet(0x04, 72)
        _denied(wire, previous)
        _require(lab, f"in {SKY} if block 0 97 103 air")
        lab.send(f"data get entity QdCity Inventory[{{Slot:{slot}b}}]")
        stack = lab.wait("QdCity has the following entity data:")
        if '"minecraft:bricks"' not in stack or not re.search(r"count: 2\b", stack):
            raise AssertionError("protected placement consumed a brick")
        print("PASS sky protection, two denials, torch intact and bricks unspent", flush=True)
    finally:
        p._send(0x36, struct.pack(">h", 0))
        lab.send(f"execute if items entity QdCity hotbar.{slot} minecraft:bricks run item replace entity QdCity hotbar.{slot} with air")
        lab.send(f"execute in {SKY} run setblock 0 97 103 air")


def _menu(p, packet, command="hub warp", marker="中心星泉广场", slot=None, receipt=None, *, entity=None):
    if entity is None:
        p.command(command)
    else:
        # Protocol 777 Interact: main hand, zero relative hit vector, no secondary action.
        p._send(0x1A, _varint(entity) + b"\0\0\0")
    menu, screen = packet(0x3C)
    try:
        if command == "hub warp" and "浮空岛 · 星光罗盘".encode() not in screen.getvalue():
            raise AssertionError("wrong hub menu")
        if entity is not None and command.encode() not in screen.getvalue():
            raise AssertionError(("unexpected landmark title", command))
        _, contents = packet(0x12, menu)
        state = _readint(contents)
        size = 54 if command == "sky forge" else 27
        if _readint(contents) != size + 36 or marker.encode() not in contents.getvalue():
            raise AssertionError(("wrong inventory size or missing marker", command, size, marker))
        if slot is not None:
            # Server-side menu handlers defer actions by a tick. Keep the original window
            # open until its own receipt has arrived, without predicting inventory changes.
            click = struct.pack(">hBBBB", slot, 0, 0, 0, 0)
            p._send(0x12, _varint(menu) + _varint(state) + click)
            if receipt is not None:
                p.wait(receipt, 12)
        print("PASS", command, size, "slots", marker, receipt or "", flush=True)
        return contents.read()
    finally:
        if slot is None:
            p._send(0x13, _varint(menu))


def _resource_pack(wire, packet):
    """Exercise the server's optional pack handshake without fetching or rendering the ZIP."""
    p = wire.p
    p._guard()

    def request(command, expected):
        p.command(command)
        try:
            ident, data = wire.packs.get(timeout=8)
        except queue.Empty:
            p.check()
            raise TimeoutError(("missing resource pack packet", command, hex(expected))) from None
        if ident != expected:
            raise AssertionError(("unexpected resource pack packet", command, hex(ident)))
        return data

    def push():
        data = request("sky pack", 0x52)
        uid = data.read(16)
        url = data.read(_readint(data)).decode("utf-8")
        digest = data.read(_readint(data)).decode("ascii")
        if not re.fullmatch(PACK_URL, url) or digest != PACK_SHA1 or data.read(1) != b"\0":
            raise AssertionError("expected the pinned optional sky pack URL, SHA-1 and required=false")
        print("PASS optional pack push", url, digest, flush=True)
        return uid, url

    def compass(stage, loaded=False):
        items = _menu(p, packet)
        models = ("qideng_sky:tea_bloom", "qideng_sky:plaza_halo", "qideng_sky:sky_seal")
        if loaded:
            missing = [key for key in models if _string(key) not in items]
            if missing:
                raise AssertionError(("missing compass item models", missing))
        elif b"qideng_sky:" in items or b"qiandeng:vfx/" in items:
            raise AssertionError(("custom compass model without a loaded pack", stage))
        print("PASS sky pack", stage, ", ".join(models) if loaded else "vanilla compass", flush=True)

    compass("initial")
    if not wire.packs.empty():
        raise AssertionError("unexpected resource pack packet before opt-in")
    uid, url = push()
    p._send(0x32, uid + _varint(1))  # ServerboundResourcePack: DECLINED
    compass("declined")
    if push() != (uid, url):
        raise AssertionError("sky pack identity changed on retry")
    for status, stage in ((3, "accepted"), (4, "downloaded"), (0, "successfully loaded")):
        p._send(0x32, uid + _varint(status))
        compass(stage, loaded=status == 0)
    if request("sky pack off", 0x51).read() != b"\1" + uid:
        raise AssertionError("sky pack off must remove only the offered UUID")
    compass("removed")


def _rescue(lab, wire):
    before = len(wire.positions)
    lab.send(f"execute in {SKY} run tp QdCity 0.5 16 10.5 180 0")
    lab.wait("Teleported QdCity", 25)
    for _ in range(200):
        wire.p.check()
        poses = [pos for epoch, pos in wire.positions[before:] if epoch == wire.epoch]
        if poses and poses[0][1] < 20:
            if len(poses) > 1 and math.dist(poses[-1][:3], PLAZA) < .1:
                _where(lab, SKY, PLAZA)
                wire.p.wait("跃空演练完成")
                print("PASS void rescue Y", poses[0][1], "to", poses[-1][:3], flush=True)
                return
        time.sleep(.05)
    raise AssertionError(("void rescue missing", wire.positions[before:]))


def check_sky(lab, p):
    with _observe(lab, p) as (wire, packet):
        for command, marker in (("skin status", "使用默认皮肤"),
                                ("skin set 非法名", "只允许"),
                                ("skin clear", "已清除皮肤选择")):
            p.command(command)
            p.wait(marker)
        print("PASS self skin status, invalid non-ASCII name refused, clear", flush=True)
        wire.arrive(lab, None, HOME, DEPARTURE)
        wire.arrive(lab, "sky", SKY, BRIDGE, yaw=180)
        _resource_pack(wire, packet)
        _protection(lab, wire, packet)
        wire.arrive(lab, "sky plaza", SKY, PLAZA)
        _menu(p, packet)
        wire.arrive(lab, "sky back", HOME, DEPARTURE)
        wire.arrive(lab, "sky", SKY, PLAZA)
        # This observer saw the whole respawn, including entities already visible from the plaza.
        _landmarks(lab, wire)
        _other_roles(lab, wire)
        _rescue(lab, wire)
        wire.arrive(lab, "spawn", HOME, SPAWN)
        p.check()


def check_sky_restart(lab, p):
    with _observe(lab, p) as (wire, _):
        wire.arrive(lab, None, HOME, DEPARTURE)
        wire.arrive(lab, "sky", SKY, PLAZA)
        _warp(lab, wire, 13, "苏璃茶馆", (-9.5, 97., 29.5))
        _answer(p, "苏璃", "还记得上次吗", "上回聊的是茶点。", "tea")
        print("PASS 苏璃 recalled 茶点 after restart", flush=True)
        wire.arrive(lab, "sky back", HOME, DEPARTURE)
        p.check()


def _warp(lab, wire, slot, label, target):
    before = len(wire.positions)
    with _watch(lab, wire.p) as packet:
        _menu(wire.p, packet, "sky warp", label, slot)
    for _ in range(240):
        wire.p.check()
        if len(wire.positions) > before:
            epoch, pose = wire.positions[-1]
            if epoch == wire.epoch and wire.world == SKY and math.dist(pose[:3], target) < 7:
                x, y, z = target
                _require(lab, f"in {SKY} positioned {x} {y} {z} if entity @a[name=QdCity,distance=..7]")
                return pose[:3]
        time.sleep(.05)
    raise AssertionError(("missing sky warp confirmation", target, wire.positions[before:]))


def _answer(p, role, question, marker, service):
    # Match the named speaker, answer and linked service in one private chat component.
    p.command("sky talk" + (f" {role} {question}" if question else ""))
    parts = (f"【{role}】", marker, "/sky " + service)
    try:
        p.wait(re.compile(r"(?s)\A" + "".join(f"(?=.*{re.escape(s)})" for s in parts)))
    except TimeoutError as exc:
        raise AssertionError(("missing sky reply", role, question, marker, service)) from exc
    print("PASS sky talk", role, question or "Dialog", marker, service, flush=True)


def _tea_talk(wire):
    p = wire.p
    _answer(p, "苏璃", "身份", "第一块松饼", "tea")
    p.command("sky talk 巴顿 身份")
    p.wait("请走到对方面前八格内")
    print("PASS distant 巴顿 refused from 苏璃茶馆", flush=True)
    _answer(p, "苏璃", "茶点", "十枚灯币的云雾红茶", "tea")
    before = wire.tea_dialogs
    _answer(p, "苏璃", "", "又见面了。", "tea")
    for _ in range(120):
        p.check()
        if wire.tea_dialogs > before:
            # No callback or inventory click: an Escape dismissal is client-local.
            print("PASS native 0x8F 苏璃 Dialog, input and service buttons", flush=True)
            return
        time.sleep(.05)
    raise AssertionError("missing native 苏璃 Dialog")


def _other_roles(lab, wire):
    for slot, role, target, marker, service in (
            (11, "林汐", (.5, 97., 99.5), "第一次走上南桥", "warp"),
            (12, "巴顿", (9.5, 97., 16.5), "锻炉里出来的是擂台配装", "forge"),
            (14, "米娅", (9.5, 97., 29.5), "我管公会的委托", "commissions"),
            (15, "艾伦", (28.5, 97., 3.), "出了金砖圈就算离场", "arena"),
            (20, "薇拉", (-10.5, 97., 15.5), "星象、符文和旅伴", "profile")):
        _warp(lab, wire, slot, role, target)
        _answer(wire.p, role, "身份", marker, service)
    wire.arrive(lab, "sky plaza", SKY, PLAZA)


def _landmarks(lab, wire):
    p = wire.p
    for kind, count in (("mannequin", 6), ("interaction", 4)):
        line = _require(lab, f"in {SKY} positioned 0 97 0 if entity @e[type=minecraft:{kind},tag=qd_sky_landmark,distance=..256]")
        if not re.search(rf"Count: {count}\b", line):
            raise AssertionError(("wrong landmark count", kind, count))
    print("PASS sky 6 mannequins and 4 interactions", flush=True)
    for slot, label, target, kind, title, marker in (
            (13, "苏璃茶馆", (-9.5, 97., 29.5), "mannequin", "苏璃茶馆", "云雾红茶"),
            (16, "西南观瀑亭", (-62.5, 97., 22.5), "interaction", "星运祈愿", "锋芒赐福")):
        inventory = _inventory(lab).split("entity data:")[-1]
        pose = _warp(lab, wire, slot, label, target)
        selector = f"@e[type=minecraft:{kind},tag=qd_sky_landmark,distance=..4,sort=nearest,limit=1]"
        _require(lab, f"at QdCity if entity {selector}")
        lab.send(f"execute at QdCity run data get entity {selector} UUID")
        line = lab.wait(r"has the following entity data: \[I;")
        words = re.search(r"\[I; (.*?)\]", line)[1].split(",")
        key = struct.pack(">4i", *map(int, words))
        for _ in range(200):
            p.check()
            if key in wire.entities:
                break
            time.sleep(.05)
        else:
            raise TimeoutError(("no AddEntity for landmark", label))
        with _watch(lab, p) as packet:
            _menu(p, packet, title, marker, entity=wire.entities[key])
        if slot == 13:
            _tea_talk(wire)
        wire.arrive(lab, "sky plaza", SKY, PLAZA)
        if inventory != _inventory(lab).split("entity data:")[-1]:
            raise AssertionError(("landmark interaction changed inventory", label))
        print("PASS sky warp slot", slot, pose, kind, label, "right-click, inventory unchanged", flush=True)


def _chest(lab):
    lab.send("data get entity QdCity equipment.chest")
    return lab.wait("QdCity has the following entity data:")


def _wait_counter(wire, attr, previous):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        wire.p.check()
        if getattr(wire, attr) > previous:
            return
        time.sleep(.05)
    raise AssertionError(("missing dialog counter increment", attr, previous))


def check_services(lab, p):
    """Observe from the previous world so the plaza chunk is seen before the shop visit."""
    with _observe(lab, p) as (wire, _):
        wire.arrive(lab,"sky",SKY,PLAZA)
        _warp(lab,wire,13,"苏璃茶馆",(-9.5,97.,29.5))
        _answer(p,"苏璃","我有点累","空椅子一直给你留着","tea")
        _answer(p,"苏璃","喝茶","今天已分享0次","tea")
        with _watch(lab, p) as packet:
            _menu(p, packet, "sky tea", "云雾红茶", 10, "分享了云雾红茶，纱织的羁绊")
        p.wait("纱织收到了！今天已分享1次")
        print("PASS 苏璃 observed real tea purchase and responded",flush=True)
        _answer(p,"苏璃","谢谢","", "tea")
        with _watch(lab, p) as packet:
            _menu(p, packet, "sky tea", "品尝云雾试饮茶", 22, "已递上一盏")
        tea_inv = _inventory(lab)
        if '"minecraft:honey_bottle"' not in tea_inv or "sky_temp_item" not in tea_inv:
            raise AssertionError(("missing temp teacup in hand", tea_inv))
        wire.arrive(lab,"sky plaza",SKY,PLAZA)
        if "honey_bottle" in _inventory(lab):
            raise AssertionError("temp teacup leaked past teahouse")
        print("PASS teahouse native CONSUMABLE cup issued and auto-returned", flush=True)

        with _watch(lab, p) as packet:
            _menu(p, packet, "sky stargaze", "轻羽赐福", 14, "轻羽赐福 · 赐福已生效")
        p.command("sky glide")
        p.wait("轻羽星翼已展开")
        glide_chest = _chest(lab)
        if '"minecraft:leather_chestplate"' not in glide_chest or "sky_temp_item" not in glide_chest or "glider" not in glide_chest:
            raise AssertionError(("missing temp glider cloak", glide_chest))
        p.command("sky glide")
        p.wait("已收起星翼披风")
        _require(lab, "unless items entity QdCity armor.chest minecraft:leather_chestplate")
        if '"minecraft:gold_ingot"' not in _inventory(lab):
            raise AssertionError("survival inventory not restored after glide off")
        print("PASS native GLIDER cloak toggled and cleanly restored inventory", flush=True)

        with _watch(lab, p) as packet:
            _menu(p, packet, "sky stargaze", "锋芒赐福", 16, "锋芒赐福 · 赐福已生效")
        for _ in range(2):
            with _watch(lab, p) as packet:
                _menu(p, packet, "sky forge", "凡铁巨剑", 0, "擂台已装配「凡铁巨剑」")

        before_forge = wire.forge_dialogs
        p.command("sky forge dialog")
        _wait_counter(wire, "forge_dialogs", before_forge)
        before_court = wire.court_dialogs
        p.command("sky court")
        _wait_counter(wire, "court_dialogs", before_court)
        print("PASS native 0x8F forge and court Dialog menus", flush=True)

        court = f"in {SKY} positioned 50 96 4"
        dummy = "@e[type=minecraft:mannequin,tag=qd_sky_dummy,distance=..32]"
        p.command("sky dummy")
        p.wait("测伤木桩已就位")
        _require(lab, f"at QdCity if entity {dummy}")
        dummy_inv = _inventory(lab)
        if '"minecraft:iron_sword"' not in dummy_inv or "sky_temp_item" not in dummy_inv:
            raise AssertionError(("missing temp arena gear at dummy", dummy_inv))
        p.command("sky dummy armor")
        p.wait("切换为 ARM 100")
        wire.arrive(lab, "sky plaza", SKY, PLAZA)
        _require(lab, f"{court} unless entity @e[tag=qd_sky_dummy,distance=..32]")
        print("PASS Mannequin training dummy ARM 0->100 and temp gear cleanup", flush=True)

        guard = "@e[type=minecraft:mannequin,tag=qd_sky_guardian,distance=..32]"
        _require(lab, f"{court} unless entity @e[tag=qd_sky_guardian,distance=..32]")
        with _watch(lab, p) as packet:
            _menu(p, packet, "sky arena", "重剑猛攻傀儡", 10, "重剑猛攻傀儡入场")
        _require(lab, f"at QdCity if entity {guard}")
        arena_inv = _inventory(lab)
        if '"minecraft:iron_sword"' not in arena_inv or "sky_temp_item" not in arena_inv:
            raise AssertionError(("missing temp greatsword in arena", arena_inv))
        wire.arrive(lab, "sky back", HOME, None)
        _require(lab, f"{court} unless entity @e[tag=qd_sky_guardian,distance=..32]")
        print("PASS Mannequin guardian, native weapon loadout, and clean restore on return", flush=True)
        p.check()
