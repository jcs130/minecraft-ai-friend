"""Three shop visitors in an isolated loopback city. Never grant or extend reach."""
import math
import re
from pathlib import Path
import sys
import time
sys.path.insert(0, str(Path(__file__).resolve().parent))
import village as t


def listening(lab, expected, timeout):
    deadline = time.monotonic() + timeout
    first = time.monotonic()
    while True:
        line = t.yard.send(lab, "trail status", "FRONTIER homes=")
        number = int(re.search(r"listening=(\d+)", line)[1])
        if number == expected:
            return time.monotonic() - first
        if time.monotonic() > deadline:
            raise AssertionError(("waiting shopkeepers", number, expected))
        time.sleep(.15)


def location(lab, tag):
    lab.send(f"data get entity @e[tag={tag},limit=1] Pos")
    line = lab.wait(r"has the following entity data: \[")
    return [float(n.strip().rstrip("d")) for n in re.search(r"data: \[(.*?)\]", line)[1].split(",")]


def trial():
    args = t.yard.base.options()
    lab, udp = t.prepare(args, wardrobe=True)
    try:
        with lab.run():
            t.yard.base.voice.check_udp(lab.proc.pid, udp)
            p, view = t.enter(lab)
            lab.send("time set day")
            lab.send("weather clear")
            try:
                run(lab, p, view)
            finally:
                t.yard.detach(lab, p)
                t.yard.send(lab, "save-all flush", "Saved the game", 40)
        t.shops(lab)
        t.clean(lab)
    finally:
        t.yard.base.assert_clean(lab)


def run(lab, p, view):
    for which, (style, x, y, _) in enumerate(t.TOWNS):
        t._move(lab, f"{x+.5} {y} 18.5")
        t._settled(lab, x, False)
        tag = f"qd_worker_{style}_0"
        actor = t._single(lab, tag)
        view.check_face(actor, f"s{style}0", False)
        # As in frontier_trade, allow newly tracked shops to start ticking before approaching.
        time.sleep(1.4)
        t.yard.send(lab, f"execute at @e[tag={tag},limit=1] run tp QdCity ~ ~ ~0.8", "Teleported QdCity")
        time.sleep(.22)
        listening(lab, 0, 1)
        view.window.click(p, actor, True)
        p.wait(("沈穗", "千代", "艾妲")[style] + "　", 4)
        print("PASS actual greeting", style, flush=True)
        listening(lab, 1, 3)
        start = location(lab, tag)
        time.sleep(1.15)
        delta = math.dist(start, location(lab, tag))
        assert delta < .75, delta
        listening(lab, 1, .5)
        if which == 0:
            elapsed = listening(lab, 0, 4)
            assert elapsed >= .65
            reason = "timeout"
        elif which == 1:
            t._move(lab, f"{x+.5} {y} 18.5")
            elapsed = listening(lab, 0, 1)
            reason = "visitor left"
        else:
            view.window.offers.clear()
            view.window.click(p, actor, False)
            assert view.window.offers.wait(2) and view.window.count > 0
            elapsed = listening(lab, 0, 1)
            p._send(0x13, t._varint(view.window.menu))
            reason = "merchant screen"
        assert t._single(lab, tag) == actor
        print("PASS", style, reason, "drift", round(delta, 2), "release", round(elapsed, 2), flush=True)
        p._send(0x2B, b"\0")


if __name__ == "__main__":
    trial()
