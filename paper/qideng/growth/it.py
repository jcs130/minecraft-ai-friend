"""P4 integration exercise on a new local Paper world, including one real trade."""
from pathlib import Path
import sqlite3
import struct
import sys
import threading

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from lab import Lab, build, options
from client import Client, _readint, _varint


class Trader(Client):
    """The only menu in this fixture is the synthetic villager's single offer."""
    menu = None
    state = 0

    def __init__(self, port):
        super().__init__(port, "QdGrowth")
        self.opened = threading.Event()
        self.result = threading.Event()

    def _receive(self, ident, buf):
        if self.phase == "play" and ident == 0x3C:
            self.menu = _readint(buf)
            self.opened.set()
        elif self.phase == "play" and ident in (0x12, 0x14):
            if _readint(buf) == self.menu:
                self.state = _readint(buf)
                if ident == 0x14 and struct.unpack(">h", buf.read(2))[0] == 2 and _readint(buf):
                    self.result.set()
        else:
            super()._receive(ident, buf)

    def trade(self):
        if not self.opened.wait(2):
            self.check()
            raise RuntimeError("merchant screen never opened")
        self._send(0x34, _varint(0))  # select the first offer
        if not self.result.wait(2):
            self.check()
            raise RuntimeError("merchant did not offer a result")
        # Shift-click output slot, no client-predicted slot changes, empty cursor.
        click = _varint(self.menu) + _varint(self.state) + struct.pack(">hBBBB", 2, 0, 1, 0, 0)
        self._send(0x12, click)


def probe(lab):
    peer = Trader(lab.port).start()
    lab.peers.append(peer)
    lab.send("qdgrowth probe")
    if "FAIL" in lab.wait("P4 (merchant open|FAIL)"):
        raise RuntimeError("growth setup failed")
    peer.trade()
    if "FAIL" in lab.wait("P4 (PASS xp=2 mana=4 actors=2|FAIL)"):
        raise RuntimeError("growth live checks failed")
    peer.check()


def verify_receipts(home):
    db = home / "plugins/QidengGrowth/growth.sqlite"
    connection = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
    try:
        counts = connection.execute(
            "SELECT state, count(*) FROM operations GROUP BY state ORDER BY state").fetchall()
        if dict(counts) != {"APPLIED": 4, "CANCELLED": 2, "EQUIPPED": 2, "LEARNED": 2}:
            raise RuntimeError(f"unexpected receipts {counts}")
        items = connection.execute(
            "SELECT count(*), count(DISTINCT actor) FROM outfitted").fetchone()
        if items != (2, 2):
            raise RuntimeError(f"unexpected equipment registry {items}")
        print("PASS P4 durable receipts", counts)
    finally:
        connection.close()


if __name__ == "__main__":
    args = options()
    lab = Lab(args, [build("growth", args.cache)])
    with lab.run():
        probe(lab)
    lab.wait("P4 closed unresolved=0 fixtures=0")
    verify_receipts(lab.home)
    with lab.run():
        lab.join("QdGrowth")
        lab.send("qdgrowth replay")
        lab.wait("P4 REPLAY actors=2 learned=2 xp=2 mana=4 generation=2")
    lab.wait("P4 closed unresolved=0 fixtures=0")
    verify_receipts(lab.home)
    print("PASS P4 Paper growth and cold restart")
