"""New synthetic visitor, no legacy seal or archive. Only the public display is installed."""
from keepsake_it import (fixture, t, yard, travel, depart, loaded, inspect_hall, artificial, ask)
from pathlib import Path
import hashlib, os, time
from correspondence import press


def main():
    args = yard.base.options()
    lab, _ = fixture(args)
    folder = lab.home / "plugins/QidengGuild"
    data = Path(os.environ["QIDENG_TEST_EXHIBIT"]).read_bytes()
    assert hashlib.sha256(data).hexdigest() == "878c6c0c68d697199de348876a4ef2f647a1cce42848f01131da05b1eb58228f"
    assert not (folder / "hall.qmh").exists() and not (folder / "custodian.seal").exists()
    with (folder / "rain.exhibit").open("xb") as out:
        out.write(data)
    try:
        with lab.run():
            loaded(lab)
            p, v = t.enter(lab)
            artificial(lab)
            travel(lab, p.name, (-44, 75, -14))
            time.sleep(2.2)
            page = ask(v, "阿莉娅", "我的相册在哪", "雨夜里的公会")
            assert "萌萌的原展照" in str(page) and "睡莲" in str(page)
            press(v, page, "看旧物")
            view = v.page("西墙旧物")
            assert "查看原位清单" not in str(view) and "翻阅藏书" not in str(view)
            travel(lab, p.name, (-42, 74, 6))
            time.sleep(2.2)
            inspect_hall(lab)
            depart(lab, p, 0)
        t.clean(lab)
        print("PASS approved original wall, anonymous to the archive, no private book or contents")
    finally:
        yard.base.assert_clean(lab)


if __name__ == "__main__":
    main()
