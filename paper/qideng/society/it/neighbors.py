"""Observe unprompted activity, introduce two shopkeepers, and check the public record."""
import sqlite3
import sys
import time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import village as t
from village import yard, _move, _settled, cmd, stats, until


def press(lab, p, view):
    cmd(p, "news")
    result = view.page("灯河镇报")
    assert "沈穗和江舟互通书信" in str(result["body"]), result["body"]
    assert "QdCity" not in str(result["body"]) and "喜欢" not in str(result["body"])
    print("PASS two newly introduced shopkeepers wrote to each other", flush=True)


def main():
    lab, udp = t.prepare(yard.base.options(), t.LOCAL, 35)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            p, view = t.enter(lab)
            lab.send("weather clear")
            lab.send("time set 1000")
            _move(lab, "0.5 71 9.5")
            _settled(lab, 0, False)
            auto = until(lab, lambda d: d["planned"] > 0 and d["pairs"] > 0,
                         "unprompted two-sided social activity witnessed by an idle player", 95)
            assert auto["private"] == 0
            assert auto["local"] == 0 and auto["scripts"] >= 3
            _move(lab, "@e[tag=qd_worker_0_0,limit=1]")
            time.sleep(.6)
            before = stats(lab, "s00")
            cmd(p, "沈穗")
            view.talk(view.page("沈穗"), "请你捎信给江舟，问问鱼行最近的生意吧。")
            d = until(lab, lambda x: x["letters"] > before["letters"] and x["private"] > 0,
                      "chooses a named neighbor outside the original circle", 22)
            assert d["scripts"] >= before["scripts"]+2
            if t.LOCAL:
                assert d["local"] >= before["local"]+1
            press(lab, p, view)
            # A second district cannot be reached by this actor, even if its chunks happen to be loaded.
            time.sleep(1.8)
            cmd(p, "talk 沈穗 请捎信给青岚，问问最近的生意")
            d2 = until(lab, lambda x: x["private"] > d["private"], "out-of-town contact remains unavailable", 15)
            assert d2["letters"] == d["letters"] and d2["meetings"] == 0
            yard.detach(lab, p)
        with sqlite3.connect((lab.home / "plugins/QidengSociety/diary.sqlite").resolve().as_uri() + "?mode=ro", uri=True) as db:
            rows = set(db.execute("SELECT actor,peer FROM bonds WHERE peer LIKE 'a:%'"))
            assert {("s00", "a:s03"), ("s03", "a:s00")} <= rows
            assert not any("s11" in row for pair in rows for row in pair)
            assert ("s00","a:s01") not in rows
            print("PASS addressed contact committed both ways; no substitute recipient or remote mail", flush=True)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__ == "__main__":
    main()
