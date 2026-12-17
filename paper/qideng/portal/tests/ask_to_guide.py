"""Browser to game contract, using only a local projection and disposable Paper identities."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[1] / "society/it")]
from browser import chromium, sync_playwright
from directions import setup, t


def questions(path):
    file = path.resolve(strict=True)
    assert file.name == "public-board.json" and file.parent.name.startswith("qd-")
    residents = json.loads(file.read_bytes())["residents"]
    assert len({x["portrait"] for x in residents}) == len(residents) == 40
    run = subprocess.Popen(["node", HERE / "preview.mjs", file], stdin=subprocess.PIPE,
                           stdout=subprocess.PIPE, text=True)
    result = []
    try:
        port = int(run.stdout.readline().split()[-1])
        with sync_playwright() as pw:
            web = chromium(pw)
            try:
                page = web.new_page(viewport={"width": 1024, "height": 840}, locale="zh-CN")
                page.set_default_timeout(6500)
                page.add_init_script("""Object.defineProperty(navigator,'clipboard',{value:{
                    async writeText(text){window.phrase=text}
                }})""")
                page.goto(f"http://127.0.0.1:{port}/#people")
                page.locator(".person").first.wait_for()
                for person in residents:
                    role, name = person["portrait"], person["name"]
                    assert re.fullmatch(r"[a-z0-9]{2,8}", role)
                    assert re.fullmatch(r"[\u3400-\u9fff]{2,10}", name)
                    page.locator(".person").filter(has=page.get_by_role("heading", name=name, exact=True)).click()
                    assert page.locator("#subject").inner_text() == name
                    page.evaluate("window.phrase=null")
                    page.locator("dialog .ask").click()
                    text = page.evaluate("window.phrase")
                    assert text == name + "在哪？"
                    result.append((role, name, text, person["district"]))
                    page.keyboard.press("Escape")
            finally:
                web.close()
    finally:
        run.stdin.close()
        run.wait(timeout=8)
    assert sum(row[-1] == "浮空岛" for row in result) == 6
    print("PASS 40 browser copy buttons, known simple phrases only", flush=True)
    return result


def test(args, cases):
    lab, udp = t.prepare(args)
    print("ASK LAB", lab.home.name, flush=True)
    try:
        with lab.run():
            t.yard.base.voice.check_udp(lab.proc.pid, udp)
            p, _, a, q, _, b = setup(lab)
            # New labs build the pier lazily. Require the real workshop to finish
            # placement before testing its seven residents from the town square.
            t.yard.command(q, "go", "驿站抵达 · 百工渡")
            t.yard.until(lab, t.yard.active, 35, "installed quay and seven workers")
            t.yard.send(lab, "tp QdOther .5 71 1.5", "Teleported QdOther")
            t._move(lab, "-3.5 71 7.5 -90 18")
            for role, name, text, town in cases:
                sky = town == "浮空岛"
                a.reset()
                a.links.clear()
                b.links.clear()
                b.reset()
                p.say(text)
                p.wait(name + "常在" if sky else "找" + name)
                if not sky:
                    frame = a.wait(lambda f: f.get("role") == role)
                    assert frame["world"] == "minecraft:overworld"
                    assert frame["kind"] in ("resident", "district")
                    expected = "找" + name + (" · 先到" + town if frame["kind"] == "district" else "")
                    assert frame["title"] == expected, (frame["title"], expected)
                time.sleep(.74)
                assert a.links and a.links[-1].startswith("qidengcommons:menu unpin " + role + " "), (name, a.links)
                assert not b.links and not any(f.get("title", "").startswith("找" + name) for f in list(b.events))
                if sky:
                    assert not any(f.get("role") == role for f in list(a.events))
                print("PASS", role, name, "boarding" if sky else frame["kind"], flush=True)
            t.yard.detach(lab, q, p)
        t.clean(lab, [row[2] for row in cases])
    finally:
        t.yard.base.assert_clean(lab)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions required")
    extra = argparse.ArgumentParser(add_help=False)
    extra.add_argument("--board", required=True, type=Path)
    opts, rest = extra.parse_known_args()
    sys.argv[1:] = rest
    args = t.yard.base.options()
    test(args, questions(opts.board))
