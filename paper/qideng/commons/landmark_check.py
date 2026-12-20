"""Protocol 777 landmark checks for an authenticated, survival QdCity on a fresh Lab."""
from contextlib import contextmanager
import queue
import re
import struct
import time

from checks import _empty, _expect, _inventory, _position, _varint, _watch


# Layout.of(2603277, 1152, 0) offsets the east cell by (-96,-111) and rotates styles.
# These are centre X/Z values. Both vaults use Layout.grade(0, -134) == 89.
VAULTS = (
    (0, -134, "潮汐水宫", "dark_prismarine"),
    (1056, -245, "琥珀熔坊", "polished_blackstone_bricks"),
)


def _travel(lab, peer, x, y, z):
    lab.send(f"execute in minecraft:overworld run tp QdCity {x + .5} {y} {z + .5} 180 0")
    lab.wait("Teleported QdCity", 60)
    for _ in range(300):
        peer.check()
        if peer.pose[:3] == (x + .5, y, z + .5):
            time.sleep(.3)
            return
        time.sleep(.1)
    raise TimeoutError("missing client position change")


def _equip(lab, peer, item, count=1):
    lab.send(f"item replace entity QdCity hotbar.0 with minecraft:{item} {count}")
    if f'"minecraft:{item}"' not in _inventory(lab):
        raise AssertionError("failed to equip synthetic player")
    peer._send(0x36, struct.pack(">h", 0))


@contextmanager
def _hint(peer, title, x, z, operation):
    """Keep only matched, fixed landmark text from action bars, never chat or raw packets."""
    original = peer._receive
    found = queue.Queue()
    match = re.compile(rf"{title}[\u3400-\u9fff ·｜|：]{{0,32}}入口\s+{x} 90 {z + 10}(?!\d)"
                       r"(?:[ ·东西南北上下楼层格0-9]+)?")

    def receive(ident, buf):
        if peer.phase == "play" and (ident == 0x59 or (ident == 0x7C and buf.getvalue()[-1:] == b"\1")):
            fragment = match.search(buf.getvalue().decode("utf-8", "replace"))
            if fragment:
                found.put(fragment[0])
        original(ident, buf)

    peer._receive = receive
    try:
        yield
        try:
            actual = found.get(timeout=5)
        except queue.Empty:
            peer.check()
            raise AssertionError(("missing landmark action bar", operation, title, x, 90, z + 10)) from None
        print("PASS", operation, "action bar", actual, flush=True)
    finally:
        peer._receive = original


def _dig(peer, packet, block, face, seq):
    # PlayerAction: START and STOP, using the same real tool in the unprotected control.
    peer._send(0x21, bytes([1]))
    peer._send(0x0D)
    # 26.3 added CHANGE_DESTROY_DIRECTION at index 1. Index 2 aborts.
    for action in (0, 3):
        peer._send(0x29, bytes([action]) + _position(*block) + bytes([face]) + _varint(seq))
        packet(0x04, seq)
        seq += 1
        if action == 0:
            for _ in range(40):
                peer._send(0x0D)
                time.sleep(.055)


def _place(peer, packet, support, face, seq):
    # UP = 1, SOUTH = 3. Use the centre of the clicked face with the main hand.
    point = (.5, 1., .5) if face == 1 else (.5, .5, 1.)
    hit = _position(*support) + struct.pack(">Bfff??", face, *point, False, False)
    peer._send(0x42, b"\0" + hit + _varint(seq))
    packet(0x04, seq)


def _walk(lab, peer, x, z, title, floor):
    _travel(lab, peer, x, 90, z + 14)
    # Survey starts at +14. Cross the actual arch at +10 and stop just short of the stairs.
    for dz in range(14, 8, -1):
        _expect(lab, f"block {x} 89 {z + dz} minecraft:{floor}")
        for y in (90, 91):
            _expect(lab, f"block {x} {y} {z + dz} minecraft:air")
    for step in range(1, 26):
        peer._send(0x1E, struct.pack(">dddB", x + .5, 90., z + 14.5 - step / 5, 1))
        peer._send(0x0D)  # 777 accepts one position per client tick.
        time.sleep(.06)
    _expect(lab, f"entity @a[name=QdCity,x={x + .5},y=90,z={z + 9.5},distance=..0.25]")
    print("PASS", title, "walked 5 blocks through arch", x, 90, z + 10, flush=True)


def _vault(lab, peer, packet, site, seq):
    x, z, title, stone = site
    _walk(lab, peer, x, z, title, stone)
    peer.command("trail entrance")
    peer.wait(f"{title} · 遗迹保护｜入口 {x} 90 {z + 10}")
    # Vaults.entrance places its sign on the opposite pier. This south face is exposed.
    _travel(lab, peer, x + 4, 90, z + 12)
    wall = (x + 4, 91, z + 10)
    original = f"block {x + 4} 91 {z + 10} minecraft:{stone}"
    vacant = f"block {x + 4} 91 {z + 11} minecraft:air"
    _expect(lab, original)
    _expect(lab, vacant)
    _equip(lab, peer, "netherite_pickaxe")
    with _hint(peer, title, x, z, "dig"):
        _dig(peer, packet, wall, 3, seq)
    _expect(lab, original)
    time.sleep(1.2)  # Separate the two denials beyond the 0.75 s hint cooldown.
    _equip(lab, peer, stone, 2)
    with _hint(peer, title, x, z, "place"):
        _place(peer, packet, wall, 3, seq + 2)
    _expect(lab, vacant)
    _expect(lab, original)
    if not re.search(r"count: 2\b", _inventory(lab)):
        raise AssertionError("protected placement consumed the block")


def _control(lab, peer, packet):
    x, z, _, stone = VAULTS[1]
    # The east cell's north road is outside the vault. Use a real untouched paving block.
    _travel(lab, peer, x, 90, z + 24)
    target = (x, 90, z + 22)
    location = f"block {x} 90 {z + 22} minecraft:"
    _expect(lab, location + "air")
    _equip(lab, peer, stone, 2)
    _place(peer, packet, (x, 89, z + 22), 1, 47)
    _expect(lab, location + stone)
    if not re.search(r"count: 1\b", _inventory(lab)):
        raise AssertionError("expected one consumed block")
    _equip(lab, peer, "netherite_pickaxe")
    _dig(peer, packet, target, 3, 48)
    time.sleep(.4)
    _expect(lab, location + "air")
    print("PASS outside vault, placed and mined", stone, *target, flush=True)


def _piece(lab, peer, packet, x, y, z, key, protected, seq):
    # Check the real piece before preparing a disposable block fixture in this Lab only.
    _travel(lab, peer, x, 240, z)
    lab.send(f"trail audit piece {x} {y} {z}")
    result = lab.wait("PIECE ")
    if f"PIECE {key} guarded={str(protected).lower()}" not in result:
        raise AssertionError(result)
    lab.send(f"fill {x-1} {y} {z} {x} {y+2} {z} air")
    lab.send(f"fill {x-1} {y-1} {z} {x} {y-1} {z} stone")
    lab.send(f"setblock {x} {y} {z} torch")
    _expect(lab, f"block {x} {y} {z} minecraft:torch")
    _travel(lab, peer, x-1, y, z)
    peer._send(0x29, bytes([0])+_position(x,y,z)+bytes([1])+_varint(seq))
    packet(0x04, seq)
    _expect(lab, f"block {x} {y} {z} minecraft:"+("torch" if protected else "air"))
    print("PASS registered piece and dig", key, (x, y, z), "protected" if protected else "open", flush=True)


def check_landmarks(lab, peer):
    with _watch(lab, peer) as packet:
        try:
            _empty(lab)
            _piece(lab, peer, packet, -364, 66, 98, "nova_structures:shrine_biome_tier_3", True, 36)
            _piece(lab, peer, packet, -266, 32, 230, "minecraft:mineshaft", False, 37)
            _piece(lab, peer, packet, -165, -10, -91, "terralith:underground/mining_outpost", False, 38)
            _piece(lab, peer, packet, -248, -35, -425, "nova_structures:cave_chamber", False, 39)
            for i, site in enumerate(VAULTS):
                _vault(lab, peer, packet, site, 41 + 3 * i)
            _control(lab, peer, packet)
        finally:
            if not peer._kicked:
                _travel(lab, peer, 0, 71, 0)
                _empty(lab)
