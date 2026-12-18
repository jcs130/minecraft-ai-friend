"""Three synthetic Paper 26.3 clients on a fresh loopback Lab. No real accounts."""
import io
import math
import re
import shutil
import struct
import time

from it import base, build, check_ready, depart
from sky_check import HOME, PLAZA, SKY, _Travel, _inventory, _require
from client import _readint, _string, _varint


def _velocity(stream):
    """Protocol 777 LpVec3 uses two low bytes followed by a big-endian high word."""
    lo = stream.read(1)[0]
    if not lo:
        return (0., 0., 0.)
    mid, high = struct.unpack(">BI", stream.read(5))
    scale = (lo & 3) | ((_readint(stream) << 2) if lo & 4 else 0)
    bits = lo | mid << 8 | high << 16
    return tuple((min((bits >> k) & 32767, 32766) / 16383 - 1) * scale for k in (3, 18, 33))


class Fighter(base.Citizen):
    own_id = None
    observe_roll = False
    cooldown = 0
    impulse = None

    def _receive(self, ident, buf):
        if self.phase == "play" and ident == 0x32:
            self.own_id = struct.unpack_from(">i", buf.getvalue(), buf.tell())[0]
        if self.phase == "play" and self.observe_roll and ident in (0x16, 0x67):
            data = io.BytesIO(buf.getvalue()[buf.tell():])
            group = _string("qideng:dodge")
            if ident == 0x16 and data.read(len(group)) == group:
                self.cooldown = max(self.cooldown, _readint(data))
            if ident == 0x67 and _readint(data) == self.own_id:
                x, y, z = _velocity(data)
                if abs(math.hypot(x, z) - .78) < .01 and abs(y - .12) < .01:
                    self.impulse = (x, y, z)
        super()._receive(ident, buf)


def _until(peer, predicate, label, seconds=10):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        peer.check()
        if predicate():
            return
        time.sleep(.05)
    raise AssertionError((peer.name, label, peer.pose, peer.cooldown, peer.impulse))


def _enter(lab, name):
    p = Fighter(lab, name).start()
    p.wait("首次 /register")
    p.register()
    p.wait("验证通过", 20)
    p.wait("栖灯手册")
    assert p.own_id is not None
    wire = _Travel(p, HOME)
    p._send, p._receive = wire.send, wire.receive
    p.command("sky")
    p.wait("浮空岛 · 南引桥", 30)
    _until(p, lambda: wire.world == SKY and wire.loaded == wire.epoch > 0, "island load", 30)
    p.command("sky plaza")
    _until(p, lambda: math.dist(p.pose[:3], PLAZA) < .1, "plaza")
    _require(lab, f"at {name} if dimension {SKY}")
    return p


class Invite:
    """Peer.wait matcher over the redacted system component, including both click events."""
    def __init__(self, challenger):
        self.challenger = challenger.name
        self.token = None

    def search(self, text):
        if self.challenger + " 向你发起东斗技场" not in text:
            return False
        number = re.search(r"邀请编号 ([0-9a-f]{12})", text)
        assert number, "missing plain-text invitation number"
        self.token = number[1]
        for action in ("accept", "decline"):
            assert f"/sky duel {action} {self.token}" in text, "button/token mismatch"
        return True


def _invite(challenger, target):
    challenger.command("sky duel " + target.name)
    challenger.wait("已向 " + target.name + " 发出东斗技场")
    message = Invite(challenger)
    target.wait(message)
    return message.token


def _roll(lab, target):
    # Select the temporary feather, then use main hand in air. No F/swap shortcut.
    target._send(0x36, struct.pack(">h", 2))
    def selected():
        line = base.test(lab, "execute if items entity QdCity weapon.mainhand minecraft:feather",
                         "Test passed|Test failed")
        return "Test passed" in line
    _until(target, selected, "select dodge feather")
    target.observe_roll = True
    target._send(0x43, _varint(0) + _varint(1) + struct.pack(">ff", *target.pose[3:]))
    _until(target, lambda: target.cooldown == 50 and target.impulse is not None, "dodge velocity + cooldown")
    target.observe_roll = False
    print("PASS right-click dodge", tuple(round(v, 3) for v in target.impulse),
          "cooldown ticks", target.cooldown, flush=True)


def check_duel(lab):
    target = _enter(lab, "QdCity")
    first = _enter(lab, "QdOther")
    second = _enter(lab, "QdLongAccount_01")
    lab.send("item replace entity QdCity hotbar.4 with minecraft:gold_ingot 5")
    before = _inventory(lab).split("entity data:")[-1]
    assert "gold_ingot" in before
    old = _invite(first, target)
    current = _invite(second, target)
    assert old != current
    for action in ("accept", "decline"):
        target.command(f"sky duel {action} {old}")
        target.wait("这份约战邀请已失效")
        target.command("sky duel " + action)
        target.wait("尚未应答")
        repeat = Invite(second)
        target.wait(repeat)
        assert repeat.token == current
    first.command("sky duel accept " + current)
    first.wait("这份约战邀请已失效")
    assert before == _inventory(lab).split("entity data:")[-1]
    print("PASS stale buttons, unnumbered replies and wrong recipient preserve latest offer", flush=True)

    target.command("sky duel accept " + current)
    for peer in (target, second):
        peer.wait("约战开始！" + second.name + " vs " + target.name)
    for peer, x in ((target, 55.5), (second, 45.5)):
        _until(peer, lambda: math.dist(peer.pose[:3], (x, 96., 4.5)) < .1, "arena position")
    _require(lab, "in qideng:sky positioned 0.5 97 10.5 if entity @a[name=QdOther,distance=..4]")
    assert "arena_dodge" in _inventory(lab)
    _roll(lab, target)
    target.command("sky duel leave")
    target.wait("1v1 约战结束")
    second.wait("1v1 约战获胜")
    target.command("sky duel accept " + current)
    target.wait("这份约战邀请已失效")
    assert before == _inventory(lab).split("entity data:")[-1]
    print("PASS correct opponent, single-use acceptance and inventory restoration", flush=True)
    for peer in (second, first):
        peer.check()
        peer.close()
        lab.peers.remove(peer)
        lab.wait(peer.name + " left the game")
    for act, label in ((1,"西北星环圣塔"),(2,"西北星环圣塔·星冕深层")):
        target.command(f"sky spire start act{act}")
        target.wait(label + " · 第 1/3 波", 15)
        _until(target, lambda: math.dist(target.pose[:3], (-68.5, 110., -73.5)) < .1, "spire landing")
        assert "arena_dodge" in _inventory(lab)
        target.command("sky plaza")
        _until(target, lambda: math.dist(target.pose[:3], PLAZA) < .1, "return from spire")
        _until(target, lambda: before == _inventory(lab).split("entity data:")[-1], "remove temporary spire gear")
        print("PASS spire act",act,"first wave, plaza exit and inventory restoration",flush=True)
    target.check()
    depart(lab, target)


def main():
    args = base.options()
    jar = build("cloud", args.cache)
    lab, _ = base.setup(args)
    shutil.copy2(jar, lab.home / "plugins")
    try:
        with lab.run():
            check_ready(lab)
            check_duel(lab)
    finally:
        base.assert_clean(lab)


if __name__ == "__main__":
    main()
