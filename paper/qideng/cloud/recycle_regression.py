"""Real inventory, player save and SQL failure recovery on a new local Paper world only."""
import gzip
import queue
import re
import shutil
import sqlite3
import time

from it import base, build, check_ready, depart
from sky_check import BRIDGE, DEPARTURE, HOME, SKY, _observe, _require
from sky_verify import nbt


class Quote:
    def search(self, text):
        match = re.search(r"RQ-[0-9A-F]{6}\b", text)
        if match:
            self.id = match[0]
            return True
        return False


def quote(player):
    marker = Quote()
    player.command("sky recycle")
    player.wait(marker)
    return "sky recycle confirm " + marker.id


def full_quote(p):
    """A fifth stack must not be hidden behind the old four-row preview."""
    receive = p._receive
    dialog = queue.Queue()

    def observe(ident, buf):
        if p.phase == "play" and ident == 0x8F and "巴顿工坊 · 物资回收".encode() in buf.getvalue():
            dialog.put(buf.getvalue())
        receive(ident, buf)

    p._receive = observe
    try:
        command = quote(p)
        frame = dialog.get(timeout=10)
        for slot in (10, 13, 14, 15, 16):
            assert f"第 {slot} 格".encode() in frame
        assert frame.count(b"item.minecraft.iron_ingot") == 5
        assert b"item.minecraft.emerald" not in frame and b"item.minecraft.diamond" not in frame
        print("PASS 0x8F shows all five stacks, including the last quoted slot", flush=True)
        return command
    finally:
        p._receive = receive


def replace(lab, slot, spec):
    lab.send(f"item replace entity QdCity {slot} with minecraft:{spec}")


def inventory(lab, iron):
    _require(lab, 'if items entity QdCity hotbar.4 minecraft:gold_ingot[count=5]')
    _require(lab, 'if items entity QdCity inventory.1 minecraft:emerald[count=4]')
    _require(lab, 'if items entity QdCity inventory.2 minecraft:diamond[minecraft:custom_data~{lab:1}]')
    if iron:
        _require(lab, f'if items entity QdCity inventory.0 minecraft:iron_ingot[count={iron}]')
    else:
        _require(lab, 'unless items entity QdCity inventory.0 *')


def snapshot(path, player):
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
        row = db.execute("SELECT coins, recycle_paid, recycle_pending, recycle_coins "
                         "FROM player_profiles WHERE uuid=?", (str(player.uuid),)).fetchone()
        if not row:
            raise AssertionError("missing synthetic wallet")
        ledger = db.execute("SELECT delta_coins FROM economy_ledger WHERE uuid=? "
                            "AND reason LIKE 'atomic_recycle:%' ORDER BY id", (str(player.uuid),)).fetchall()
    return row, [r[0] for r in ledger]


def persisted(file):
    player = nbt(gzip.decompress(file.read_bytes()))
    assert not any(stack["Slot"] == 9 for stack in player["Inventory"]), "slot 9 survived payment"
    return player["BukkitValues"]["qidengsky:recycle_receipt"]


def main():
    args = base.options()
    jar = build("cloud", args.cache)
    lab, _ = base.setup(args)
    shutil.copy2(jar, lab.home / "plugins")
    path = lab.home / "plugins/QidengSky/sky.db"
    try:
        with lab.run():
            check_ready(lab)
            p = base.enter(lab)
            with _observe(lab, p) as (wire, _):
                wire.arrive(lab, None, HOME, DEPARTURE)
                wire.arrive(lab, "sky", SKY, BRIDGE, yaw=180)
                lab.send("clear QdCity")
                replace(lab, "hotbar.4", "gold_ingot 5")
                replace(lab, "inventory.1", "emerald 4")
                replace(lab, "inventory.2", "diamond[minecraft:custom_data={lab:1}] 2")
                replace(lab, "inventory.0", "iron_ingot 3")
                inventory(lab, 3)
                start, ledger = snapshot(path, p)
                assert not ledger
                for n in range(3, 7):
                    replace(lab, f"inventory.{n}", "iron_ingot 1")
                _require(lab, "if items entity QdCity inventory.6 minecraft:iron_ingot")
                stale = full_quote(p)
                replace(lab, "inventory.0", "iron_ingot 2")
                inventory(lab, 2)
                p.command(stale)
                p.wait("背包内容在报价后发生变动")
                assert snapshot(path, p) == (start, [])
                inventory(lab, 2)
                print("PASS stale quote rejected, protected slots untouched", flush=True)

                for n in range(3, 7):
                    _require(lab, f"if items entity QdCity inventory.{n} minecraft:iron_ingot")
                    replace(lab, f"inventory.{n}", "air")
                _require(lab, "unless items entity QdCity inventory.6 *")
                command = quote(p)
                p.command(command)
                p.wait("回收完成")
                inventory(lab, 0)
                file = lab.home / "lab/players/data" / f"{p.uuid}.dat"
                paid = persisted(file)
                assert paid.startswith(command.split()[-1] + ":")
                p.command(command)
                p.wait("未找到有效报价单")
                assert snapshot(path, p) == ((start[0] + 10, paid, None, 0), [10])
                print("PASS two iron paid 10 once and persisted inventory matches receipt", flush=True)

                replace(lab, "inventory.0", "iron_ingot 3")
                inventory(lab, 3)
                next_command = quote(p)
                # Only this fresh fixture's SQLite ledger, never a caller-supplied path.
                with sqlite3.connect(path) as db:
                    db.execute("""CREATE TRIGGER lab_no_credit BEFORE INSERT ON economy_ledger
                                  WHEN NEW.reason LIKE 'atomic_recycle:%'
                                  BEGIN SELECT RAISE(ABORT,'lab_no_credit'); END""")
                p.command(next_command)
                p.wait("回收凭据待结算")
                inventory(lab, 0)
                pending = persisted(file)
                assert pending != paid and pending.startswith(next_command.split()[-1] + ":")
                assert snapshot(path, p) == ((start[0] + 10, paid, pending, 15), [10])
                print("PASS blocked credit retains durable unpaid receipt, no second spend", flush=True)
                wire.arrive(lab, "sky back", HOME, DEPARTURE)
            depart(lab, p)

        assert persisted(file) == pending
        with sqlite3.connect(path) as db:
            db.execute("DROP TRIGGER lab_no_credit")
        for i in (1, 2):
            with lab.run():
                check_ready(lab)
                p = base.enter(lab, again=True)
                deadline = time.monotonic() + 18
                expected = ((start[0] + 25, pending, None, 0), [10, 15])
                while time.monotonic() < deadline and snapshot(path, p) != expected:
                    time.sleep(.2)
                assert snapshot(path, p) == expected, "missing or repeated recovery credit"
                inventory(lab, 0)
                depart(lab, p)
            assert snapshot(path, p) == expected
            assert persisted(file) == pending
            print("PASS authenticated restart", i, "ledger [10, 15], no inventory rollback", flush=True)
    finally:
        base.assert_clean(lab)


if __name__ == "__main__":
    main()
