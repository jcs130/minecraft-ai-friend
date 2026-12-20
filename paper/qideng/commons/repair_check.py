"""Real creeper blast / repair checks on an authenticated, empty-handed disposable Lab peer."""
import queue
import struct
import time

from checks import _expect, _inventory, _position, _varint, _watch


def _tp(lab, peer, x, y, z):
    lab.send(f"execute in minecraft:overworld run tp QdCity {x + .5} {y} {z + .5} 180 45")
    lab.wait("Teleported QdCity", 45)
    for _ in range(200):
        peer.check()
        if peer.pose[:3] == (x + .5, y, z + .5):
            time.sleep(.2)
            return
        time.sleep(.05)
    raise TimeoutError("repair observer did not reach the test pad")


def _absent(lab, selector):
    lab.send("execute unless entity " + selector)
    if "Test passed" not in lab.wait("Test passed|Test failed"):
        raise AssertionError(("unexpected entity near repair test", selector))


def _blast(lab, peer, x, tag):
    # Only the fixed-size public fields of protocol 777 ClientboundExplodePacket.
    arrival = queue.Queue()
    original = peer._receive

    def receive(ident, buf):
        if peer.phase == "play" and ident == 0x24:
            a, b, c, radius, count = struct.unpack_from(">dddfi", buf.getvalue(), buf.tell())
            if abs(a - x - .5) < .1 and abs(b - 240) < .2 and abs(c - .5) < .1:
                arrival.put((time.monotonic(), radius, count))
        original(ident, buf)

    peer._receive = receive
    try:
        lab.send(f'summon minecraft:creeper {x + .5} 240 0.5 '
                 f'{{Tags:["{tag}"],NoAI:1b,ignited:1b,Fuse:30s}}')
        _expect(lab, f"entity @e[type=minecraft:creeper,tag={tag}]")
        try:
            start, radius, count = arrival.get(timeout=12)
        except queue.Empty:
            peer.check()
            raise TimeoutError(("no explosion at fixture", x)) from None
        print(f"Blast {x + .5} 240 0.5 radius={radius} packetBlocks={count}", flush=True)
        _absent(lab, f"@e[type=minecraft:creeper,tag={tag}]")
        return start
    finally:
        peer._receive = original


def _repair(lab, peer, packet, x, start):
    # Replace only the dirt hole, using the player's main hand on the top face of the pad.
    _tp(lab, peer, x + 1, 240, 2)
    lab.send("item replace entity QdCity hotbar.0 with minecraft:bricks")
    if "minecraft:bricks" not in _inventory(lab):
        raise AssertionError("failed to equip test brick")
    peer._send(0x36, struct.pack(">h", 0))
    hit = _position(x + 1, 239, 0) + struct.pack(">Bfff??", 1, .5, 1., .5, False, False)
    peer._send(0x42, b"\0" + hit + _varint(61))
    packet(0x04, 61)
    _expect(lab, f"block {x + 1} 240 0 minecraft:bricks")
    _expect(lab, f"block {x - 1} 240 0 minecraft:air")
    if not _inventory(lab).endswith("[]"):
        raise AssertionError("unexpected loot or brick not consumed")

    while time.monotonic() - start < 8:
        lab.send(f"execute if block {x - 1} 240 0 minecraft:oak_planks")
        if "Test passed" in lab.wait("Test passed|Test failed", 5):
            elapsed = time.monotonic() - start
            if not 3 <= elapsed <= 8:
                raise AssertionError(("unexpected restoration delay", elapsed))
            break
        time.sleep(.1)
    else:
        raise TimeoutError("oak planks not restored")
    time.sleep(.5)
    _expect(lab, f"block {x - 1} 240 0 minecraft:oak_planks")
    _expect(lab, f"block {x + 1} 240 0 minecraft:bricks")
    print(f"PASS oak_planks restored after {elapsed:.2f}s, player bricks retained", flush=True)


def _pad(lab, peer, packet, x, town):
    # All blocks and the observer occupy one chunk. No resistance effects or gamerule changes.
    _tp(lab, peer, x + 1, 240, 8)
    tag = f"qd_repair_probe_{x}"
    drops = f"@e[type=minecraft:item,x={x + .5},y=240,z=0.5,distance=..10]"
    _absent(lab, drops)
    _absent(lab, f"@e[tag={tag}]")
    for a in (x - 1, x, x + 1):
        _expect(lab, " if ".join(f"block {a} 239 {z} air" for z in range(10)))
    for a, z in ((x - 1, 0), (x + 1, 0), (x, 0), (x, 1)):
        _expect(lab, f"block {a} 240 {z} air")
    floor = f"{x - 1} 239 0 {x + 1} 239 9"
    try:
        lab.send(f"fill {floor} obsidian")
        lab.send(f"setblock {x - 1} 240 0 oak_planks")
        lab.send(f"setblock {x + 1} 240 0 dirt")
        lab.send(f"setblock {x} 240 1 chest")
        _expect(lab, f"block {x - 1} 240 0 oak_planks")
        _expect(lab, f"block {x + 1} 240 0 dirt")
        _expect(lab, f"block {x} 240 1 chest")
        start = _blast(lab, peer, x, tag)
        _expect(lab, f"block {x - 1} 240 0 " + ("oak_planks" if town else "air"))
        _expect(lab, f"block {x + 1} 240 0 " + ("dirt" if town else "air"))
        _expect(lab, f"block {x} 240 1 chest")
        _absent(lab, drops)
        if town:
            print("PASS town oak_planks, dirt and chest intact immediately after explosion", flush=True)
        else:
            print("PASS wilderness oak_planks and dirt both became air, chest intact", flush=True)
            _repair(lab, peer, packet, x, start)
        _expect(lab, f"block {x} 240 1 chest")
        _absent(lab, drops)
        if not _inventory(lab).endswith("[]"):
            raise AssertionError("unexpected pickup near explosion")
        print("PASS no dropped items within 10 blocks", x, flush=True)
    finally:
        lab.send(f"kill @e[type=minecraft:creeper,tag={tag}]")
        lab.send(f"setblock {x - 1} 240 0 air")
        lab.send(f"setblock {x + 1} 240 0 air")
        lab.send(f"setblock {x} 240 1 air")
        lab.send(f"fill {floor} air replace obsidian")


def check_repair(lab, peer):
    with _watch(lab, peer) as packet:
        if not _inventory(lab).endswith("[]"):
            raise ValueError("QdCity must start the repair fixture with empty inventory")
        _expect(lab, "entity @a[name=QdCity,gamemode=survival]")
        try:
            _pad(lab, peer, packet, 200, False)
            _pad(lab, peer, packet, 8, True)
        finally:
            _tp(lab, peer, 0, 71, 0)
            lab.send("clear QdCity minecraft:bricks 1")


def hold_repair(lab, peer):
    # Leave one pending block and a real living occupant in the saved chunk.
    _tp(lab, peer, 201, 240, 8)
    _expect(lab, "block 199 240 0 air")
    lab.send("fill 199 239 0 201 239 9 obsidian")
    lab.send("setblock 199 240 0 oak_planks")
    _blast(lab, peer, 200, "qd_hold")
    time.sleep(.3)
    _expect(lab, "block 199 240 0 air")
    lab.send('summon cow 199.5 240 0.5 {Tags:["qd_shelter"],NoAI:1b,PersistenceRequired:1b}')
    _expect(lab, "entity @e[tag=qd_shelter]")
    time.sleep(4.6)
    _expect(lab, "block 199 240 0 air")
    lab.send("trail status")
    lab.wait("repairSeconds=4 .*loadedPending=1")
    print("PASS occupied repair deferred to next boot", flush=True)


def finish_repair(lab, peer):
    _tp(lab, peer, 201, 240, 8)
    _expect(lab, "entity @e[tag=qd_shelter]")
    _expect(lab, "block 199 240 0 air")
    lab.send("trail status")
    lab.wait("repairSeconds=4 .*loadedPending=1")
    lab.send("tp @e[tag=qd_shelter] 201.5 240 5.5")
    time.sleep(1.1)
    _expect(lab, "block 199 240 0 oak_planks")
    lab.send("trail status")
    lab.wait("repairSeconds=4 .*restored=1 .*loadedPending=0")
    print("PASS pending block survived restart and repaired after occupant left", flush=True)
    _tp(lab, peer, 0, 71, 0)
