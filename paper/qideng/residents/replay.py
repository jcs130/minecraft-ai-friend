"""P2 Paper replay. Uses only the new isolated Lab, never an existing server."""
import re
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from lab import Client, Lab, build, options


class Witness(Client):
    """Count only fixed test markers in decompressed play packets. Do not retain transcripts."""
    def __init__(self, port, name):
        super().__init__(port, name)
        self.receipts = []
        self.wake = threading.Event()

    def _receive(self, ident, buf):
        if self.phase == "play":
            frame = buf.getvalue()
            for tag, marker in (("new", "木槿　初次见面"), ("known", "木槿　又见面"),
                                ("other", "闻潮　初次见面")):
                if marker.encode() in frame:
                    self.receipts.append(tag)
                    self.wake.set()
        super()._receive(ident, buf)

    def greet(self, resident):
        self.wake.clear()
        self.command(f"qdr talk {resident} hello")
        if not self.wake.wait(4):
            self.check()
            raise TimeoutError("no private reply")


def run():
    if not __debug__:
        raise RuntimeError("Run without -O and PYTHONOPTIMIZE so all checks execute")
    args = options()
    lab = Lab(args, [build("residents", args.cache)])
    with lab.run():
        for name in ("QdCity", "QdOther"):
            lab.peers.append(Witness(lab.port, name).start())
        city, other = lab.peers
        lab.send("time set day")
        lab.send("tp @a 8.5 -60 8.5")
        time.sleep(1)
        lab.send("fill 2 -60 2 14 -58 14 glass outline")
        lab.send("fill 3 -60 3 13 -58 13 air")
        lab.send("qdr spawn QdCity")
        lab.wait("P2 SPAWN loaded=12", 8)
        time.sleep(1)
        city.greet("r01")
        city.greet("r01")
        other.greet("r01")
        city.greet("r02")
        time.sleep(.5)
        assert city.receipts == ["new", "known", "other"] and other.receipts == ["new"]
        print("P2 PASS 4 private replies, 2 speakers, 2 players, no cross-talk")
        lab.send("qdr faults")
        lab.wait("P2 FAULTS simulated=PASS", 6)
        for mode in ("idle", "active"):
            lab.send(f"qdr bench {mode} 200")
            summary = lab.wait("P2 BENCH mode=" + mode.upper(), 24)
            assert "loadedMin=12 within32Min=12 players=2..2" in summary
            assert "modelRequests=0" in summary and "pending=0" in summary
            plans = int(re.search(r"plans=(\d+)", summary)[1])
            if mode == "idle":
                assert plans == 0
            else:
                assert plans == 60 and "results={OK=60}" in summary
        city.check()
        other.check()
    with lab.run():
        lab.join("QdCity")
        lab.send("tp @a 8.5 -60 8.5")
        time.sleep(2)
        lab.send("qdr spawn QdCity")
        lab.wait("P2 ALREADY registered=12")
        lab.send("qdr status")
        lab.wait("P2 STATUS registered=12 loaded=12 nearby=12 pending=0")
        print("P2 PASS persisted UUID bindings and refused duplicate registration")


if __name__ == "__main__":
    run()
