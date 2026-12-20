"""Protocol 777 checks for an authenticated survival QdCity on the caller's disposable Lab."""
from contextlib import contextmanager
import io
from pathlib import Path
import queue
import re
import struct
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from client import _readint, _varint


@contextmanager
def _watch(lab, peer):
    if peer.name != "QdCity" or peer._lab is not lab or peer not in lab.peers:
        raise ValueError("expected the synthetic QdCity on this Lab")
    peer.check()
    peer._guard()
    incoming = queue.Queue()
    original = peer._receive

    def receive(ident, buf):
        if peer.phase == "play" and ident in (0x04, 0x3C, 0x12):
            # Do not consume bytes from the client's own packet handler.
            incoming.put((ident, io.BytesIO(buf.getvalue()[buf.tell():])))
        original(ident, buf)

    def packet(wanted, number=None):
        end = time.monotonic() + 8
        while time.monotonic() < end:
            try:
                ident, body = incoming.get(timeout=max(0, end - time.monotonic()))
            except queue.Empty:
                break
            if ident == wanted:
                value = _readint(body)
                if number is None or number == value:
                    return value, body
        peer.check()
        raise TimeoutError(("missing play packet", wanted, number))

    peer._receive = receive
    try:
        yield packet
    finally:
        peer._receive = original


def _inventory(lab):
    lab.send("data get entity QdCity Inventory")
    return lab.wait("QdCity has the following entity data:")


def _empty(lab):
    lab.send("clear QdCity")
    if not _inventory(lab).endswith("[]"):
        raise AssertionError("fixture inventory not empty")


@contextmanager
def _pack(peer, packet, command, first):
    peer.command(command)
    peer.wait("大背包已打开")
    menu, screen = packet(0x3C)
    try:
        if "栖灯大背包".encode() not in screen.getvalue():
            raise AssertionError("wrong inventory title")
        _, contents = packet(0x12, menu)
        state = _readint(contents)
        # Six chest rows plus the 36 visible slots of the player's inventory.
        if _readint(contents) != 90 or _readint(contents) != first:
            raise AssertionError("incorrect size or first stack count")

        def transfer(slot):
            # Shift-click, no predicted slot changes, empty carried stack.
            click = struct.pack(">hBBBB", slot, 0, 1, 0, 0)
            peer._send(0x12, _varint(menu) + _varint(state) + click)

        yield transfer
    finally:
        peer._send(0x13, _varint(menu))
        peer.wait("大背包已保存")


def _verify_paper(inventory):
    if (inventory.count("Slot:") != 1 or 'id: "minecraft:paper"' not in inventory
            or not re.search(r'count: 11\b', inventory) or not re.search(r'qd_pack_test"?: 37\b', inventory)):
        raise AssertionError("expected exactly eleven marked pieces of paper")


def check_pack(lab, peer):
    with _watch(lab, peer) as packet:
        _empty(lab)
        lab.send("item replace entity QdCity hotbar.0 with minecraft:shulker_box")
        if "minecraft:shulker_box" not in _inventory(lab):
            raise AssertionError("missing container fixture")
        with _pack(peer, packet, "bp open", 0) as transfer:
            peer.command("backpack")
            peer.wait("大背包已经打开")
            transfer(81)
            peer.wait("大背包不接受嵌套容器")
        if "minecraft:shulker_box" not in _inventory(lab):
            raise AssertionError("nested container was moved")
        _empty(lab)
        lab.send("item replace entity QdCity hotbar.0 with minecraft:paper[custom_data={qd_pack_test:37}] 11")
        _verify_paper(_inventory(lab))
        with _pack(peer, packet, "bp", 0) as transfer:
            transfer(81)
        if not _inventory(lab).endswith("[]"):
            raise AssertionError("deposit did not remove the source stack")
        print("PASS 54-slot pack deposit, duplicate open and nested container rejected", flush=True)


def check_restored(lab, peer):
    with _watch(lab, peer) as packet:
        if not _inventory(lab).endswith("[]"):
            raise AssertionError("unexpected carried items after restart")
        with _pack(peer, packet, "backpack open", 11) as transfer:
            transfer(0)
        _verify_paper(_inventory(lab))
        _empty(lab)
        with _pack(peer, packet, "backpack", 0):
            pass
        print("PASS restored eleven items with custom data and withdrew the stack", flush=True)


def _position(x, y, z):
    return struct.pack(">Q", ((x & 0x3ffffff) << 38) | ((z & 0x3ffffff) << 12) | (y & 0xfff))


def _expect(lab, condition):
    lab.send("execute if " + condition)
    if "Test passed" not in lab.wait("Test passed|Test failed|position is not loaded"):
        raise AssertionError(condition)


def _tp(lab, x, y):
    lab.send(f"execute in minecraft:overworld run tp QdCity {x + .5} {y} 0.5 0 45")
    lab.wait("Teleported QdCity", 35)


def _site(lab, peer, packet, x, y, protected, seq):
    # The whole fixture and its temporary sky copy fit inside a single chunk.
    _tp(lab, x, 270)
    source = f"{x} {y - 1} 0 {x + 1} {y + 2} 1"
    backup = f"{x} 308 0 {x + 1} 311 1"
    _expect(lab, " if ".join(f"block {bx} {by} {bz} minecraft:air"
                            for bx in (x, x + 1) for by in range(308, 312) for bz in (0, 1)))
    lab.send(f"clone {source} {x} 308 0 replace")
    _expect(lab, f"blocks {source} {x} 308 0 all")
    try:
        lab.send(f"fill {source} air")
        lab.send(f"fill {x} {y - 1} 0 {x + 1} {y - 1} 1 stone")
        lab.send(f"setblock {x + 1} {y} 0 torch")
        _tp(lab, x, y)
        _empty(lab)
        lab.send("item replace entity QdCity hotbar.0 with minecraft:bricks 2")
        _expect(lab, f"block {x + 1} {y} 0 minecraft:torch")
        _expect(lab, f"block {x} {y} 1 minecraft:air")
        time.sleep(.5)
        peer._send(0x36, struct.pack(">h", 0))
        # START_DESTROY_BLOCK on an instant-break block, up face.
        peer._send(0x29, b"\0" + _position(x + 1, y, 0) + b"\1" + _varint(seq))
        packet(0x04, seq)
        expected = "torch" if protected else "air"
        _expect(lab, f"block {x + 1} {y} 0 minecraft:{expected}")
        # Main hand on the top centre of a different stone block.
        hit = _position(x, y - 1, 1) + struct.pack(">Bfff??", 1, .5, 1., .5, False, False)
        peer._send(0x42, b"\0" + hit + _varint(seq + 1))
        packet(0x04, seq + 1)
        expected = "air" if protected else "bricks"
        _expect(lab, f"block {x} {y} 1 minecraft:{expected}")
        expected = 2 if protected else 1
        lab.send("data get entity QdCity Inventory[{Slot:0b}]")
        hand = lab.wait("QdCity has the following entity data:")
        if 'id: "minecraft:bricks"' not in hand or not re.search(rf"count: {expected}\b", hand):
            raise AssertionError("wrong held item after placement")
    finally:
        _tp(lab, x, 270)
        lab.send(f"clone {backup} {x} {y - 1} 0 replace")
        _expect(lab, f"blocks {source} {x} 308 0 all")
        lab.send(f"fill {backup} air")
    print("PASS break and place", x, y, 0, "protected" if protected else "allowed", flush=True)


def check_build(lab, peer):
    with _watch(lab, peer) as packet:
        try:
            _site(lab, peer, packet, -10, 71, True, 1)
            _site(lab, peer, packet, -10, 35, True, 3)
            _site(lab, peer, packet, 160, 260, False, 5)
        finally:
            _tp(lab, 0, 71)
            _empty(lab)
