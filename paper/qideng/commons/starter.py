"""One starter delivery per ordinary protocol 777 account on a fresh loopback Paper Lab."""
import re
import time

import replay as base
from checks import _pack, _watch

GIFTS = ("leather_chestplate", "stone_pickaxe", "baked_potato", "lantern")


def stock(lab, name, expected):
    for kind, wanted in zip(GIFTS, expected, strict=True):
        result = base.test(lab, f"clear {name} minecraft:{kind} 0", "Found [0-9]+ matching|No items")
        count = 0 if "No items" in result else int(re.search(r"Found (\d+)", result)[1])
        assert count == wanted, (name, kind, wanted, count)


def enter(lab, name, returning, before=False):
    player = base.Citizen(lab, name).start()
    player.wait("首次 /register")
    if before:
        time.sleep(1.2)
        stock(lab, name, (0, 0, 0, 0))
    player.login() if returning else player.register()
    player.wait("验证通过", 20)
    return player


def depart(lab, player):
    player.check()
    player.close()
    lab.peers.remove(player)
    base.test(lab, "list", "There are 0 of a max", 20)
    base.test(lab, "save-all flush", "Saved the game", 40)


def quiet(player):
    # Longer than the retry interval. A parked delivery must not spam or replay.
    try:
        player.wait("〔启程礼〕", 3.6)
    except TimeoutError:
        player.check()
        return
    raise AssertionError("unexpected starter delivery or repeated reminder")


def preserved(lab):
    for slot, kind in (("weapon.mainhand", "stick"), ("weapon.offhand", "apple"), ("inventory.0", "paper")):
        base.test(lab, f"execute if items entity QdCity {slot} minecraft:{kind}", "Test passed")
    row = base.test(lab, "data get entity QdCity Inventory[{Slot:9b}]", "QdCity has the following entity data:")
    assert re.search(r'qd_starter_fixture"?: 37\b', row) and "count: 3" in row
    base.test(lab, "execute at QdCity unless entity @e[type=item,distance=..2] run say StarterFloorClear", "StarterFloorClear")


def existing_account(lab):
    # Provision the previously authenticated account before installing Commons.
    # Both paths are within the new Lab. Never patch player data or forge a receipt.
    jar = lab.home / "plugins/qideng-commons.jar"
    parked = lab.home / "staged-commons.jar"
    jar.rename(parked)
    try:
        with lab.run():
            p = enter(lab, "QdCity", False)
            lab.send("item replace entity QdCity hotbar.0 with minecraft:stick")
            lab.send("item replace entity QdCity weapon.offhand with minecraft:apple")
            lab.send("item replace entity QdCity inventory.0 with minecraft:paper[custom_data={qd_starter_fixture:37}] 3")
            for slot in range(1, 27):
                lab.send(f"item replace entity QdCity inventory.{slot} with minecraft:cobblestone")
            preserved(lab)
            depart(lab, p)
    finally:
        parked.rename(jar)


def run(args):
    lab, _ = base.setup(args)
    print("STARTER LAB", lab.home.name, flush=True)
    try:
        existing_account(lab)
        with lab.run():
            p = enter(lab, "QdCity", True)
            p.wait("剩 4 份")
            quiet(p)
            stock(lab, p.name, (0, 0, 0, 0))
            preserved(lab)
            with _watch(lab, p) as packets:
                with _pack(p, packets, "bp open", 0):
                    for slot in (25, 26):
                        lab.send(f"item replace entity QdCity inventory.{slot} with air")
                    quiet(p)
                    stock(lab, p.name, (0, 0, 0, 0))
            p.wait("剩 2 份")
            stock(lab, p.name, (1, 1, 0, 0))
            preserved(lab)
            depart(lab, p)
            print("PASS full bag, silent retry, container deferral, partial delivery, held items intact", flush=True)

            q = enter(lab, "QdOther", False, before=True)
            q.wait("皮革胸甲、石镐、烤马铃薯×6、灯笼×2")
            stock(lab, q.name, (1, 1, 6, 2))
            row = base.test(lab, "data get entity QdOther Inventory", "QdOther has the following entity data:")
            assert sorted(int(i) for i in re.findall(r"Slot: (-?\d+)b", row)) == [32, 33, 34, 35]
            depart(lab, q)
            print("PASS fresh account, nothing before authentication, four ordinary stacks", flush=True)
        with lab.run():
            p = enter(lab, "QdCity", True)
            p.wait("剩 2 份")
            stock(lab, p.name, (1, 1, 0, 0))
            # Spend the first two gifts. They must not return when the pending food and light arrive.
            for slot in (25, 26):
                lab.send(f"item replace entity QdCity inventory.{slot} with air")
            p.wait("烤马铃薯×6、灯笼×2")
            stock(lab, p.name, (0, 0, 6, 2))
            preserved(lab)
            depart(lab, p)
            p = enter(lab, "QdCity", True)
            quiet(p)
            stock(lab, p.name, (0, 0, 6, 2))
            preserved(lab)
            depart(lab, p)
            q = enter(lab, "QdOther", True)
            quiet(q)
            stock(lab, q.name, (1, 1, 6, 2))
            depart(lab, q)
            print("PASS partial receipt across restart, no duplicates after spending or rejoining", flush=True)
    finally:
        base.assert_clean(lab)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Tests require assertions enabled")
    run(base.options())
