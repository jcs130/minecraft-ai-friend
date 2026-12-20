"""Two synthetic players, normal play packets. Only run on a disposable loopback Lab."""
from pathlib import Path
import gzip
import hashlib
import io
import math
import queue
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "workshop/it"))
import yard
from client import _readint, _varint, _string
from life_check import _settled, _move, _single, _trade, _position, TOWNS
from sky_verify import nbt, chunks

LOCAL = "--local-model" in sys.argv
RULES = "--rules-only" in sys.argv
WARDROBE = "--wardrobe" in sys.argv
if WARDROBE:
    sys.argv.remove("--wardrobe")
if LOCAL:
    sys.argv.remove("--local-model")
if RULES:
    sys.argv.remove("--rules-only")


def prepare(args, local=False, interval=300, wardrobe=WARDROBE):
    lab, udp = yard.setup(args)
    plugins = lab.home / "plugins"
    def jar(name):
        return plugins / f"qideng-{name}.jar"
    pe = plugins / "packetevents-spigot-2.15.1.jar"
    deps = [jar(n) for n in ("residents", "frontier", "workshop", "voice", "cloud")]
    for path in (yard.build.build("society", args.cache, [pe, *deps]),
                 yard.build.build("agents", args.cache, [jar("residents"), jar("growth"), jar("voice")])):
        shutil.copy2(path, plugins)
    folder = plugins / "QidengSociety"
    folder.mkdir()
    (folder / "config.yml").write_text(
        f"local-model: {str(local).lower()}\nambient-seconds: {interval}\nvisuals: true\noffer-art-on-login: false\n", "ascii")
    # Retain explicit mode for the existing opt-in/revocation tests. The automatic case removes this override.
    cfg = plugins / "QidengVoice/config.yml"
    cfg.parent.mkdir(exist_ok=True)
    cfg.write_text("automatic: false\n", "ascii")
    if wardrobe:
        # Assemble against this run's Society and Voice jars, even on a clean checkout.
        subprocess.run([sys.executable, "-B", ROOT/"wardrobe/assemble.py", "--cache", args.cache], check=True)
        shutil.copy2(ROOT/"wardrobe/build/qideng-wardrobe.jar",plugins)
    assert len(list(plugins.glob("*.jar"))) == 19+int(wardrobe)
    return lab, udp


def stats(lab, who=""):
    row = yard.send(lab, "folk" + (" where " + who if who else ""), "FOLK ready=true cast=")
    parts = dict(re.findall(r"(\w+)=(\S+)", row))
    data = {k: int(v) if re.fullmatch(r"-?\d+", v) else v for k, v in parts.items()}
    assert data["db"] == "ok" and data["cast"] == 34
    return data


def until(lab, check, label, seconds=25, who=""):
    end = time.monotonic() + seconds
    while True:
        for p in lab.peers:
            p.check()
        data = stats(lab, who)
        if check(data):
            print("PASS", label, data, flush=True)
            return data
        if time.monotonic() > end:
            raise AssertionError((label, data))
        time.sleep(.5)


def cmd(p, text, expect=None):
    time.sleep(.44)
    p.command("folk " + text)
    if expect:
        p.wait(expect, 13)


class View(yard.Pages):
    def __init__(self, peer):
        self.kinds = {}
        self.faces = {}
        self.packs = queue.Queue()
        super().__init__(peer)

    def observe(self, ident, buf):
        if self.peer.phase == "play" and ident in (1, 0x65, 0x51, 0x52, 0x35, 0x12, 0x14):
            raw = buf.getvalue()[buf.tell():]
            f = io.BytesIO(raw)
            if ident == 1:
                number = _readint(f)
                key = uuid.UUID(bytes=f.read(16))
                self.kinds[key] = _readint(f)
            elif ident == 0x65:
                number = _readint(f)
                if b"qd_" in raw and b":entity/" in raw:
                    self.faces[number] = raw
            elif ident in (0x51, 0x52):
                self.packs.put((ident, raw))
            else:
                self.window.accept(ident, f)
        return super().observe(ident, buf)

    def check_face(self, uid, key, custom):
        limit = time.monotonic() + 7
        marker = ("qideng:entity/resident/" + key if custom else "minecraft:entity/player/wide/").encode()
        while time.monotonic() < limit:
            self.peer.check()
            packet = self.faces.get(self.window.entities.get(uid), b"")
            if marker in packet:
                assert self.kinds[uid] == 84, (key, self.kinds.get(uid))
                assert ("qd_" + key).encode() in packet, key
                assert b"\x10\x00\x7f\x11\x29" in packet and packet.endswith(b"\x13\x06\x00\xff")
                return
            time.sleep(.12)
        raise AssertionError(("missing appearance", key, self.kinds.get(uid), self.window.entities.get(uid)))

    def card(self):
        wire = self.pages.get(timeout=10)
        assert wire[:2] == b"\x00\x0a"
        page = nbt(wire[1:2] + bytes(2) + wire[2:])
        assert page["type"] == "minecraft:multi_action" and not page["pause"]
        # Mouse, keyboard and controller share exactly six widgets. No duplicate click events in the artwork.
        def callbacks(node):
            if isinstance(node, dict):
                if isinstance(node.get("id"), tuple):
                    yield node["id"]
                for child in node.values():
                    yield from callbacks(child)
            elif isinstance(node, list):
                for child in node:
                    yield from callbacks(child)
        buttons = page["actions"]
        assert len(buttons) == 6 and all("qideng:desk" in str(a["label"]) for a in buttons)
        ids = [key for a in buttons for key in callbacks(a["action"])]
        assert len(ids) == len(set(ids)) == 6 and not list(callbacks(page["body"]))
        assert "灯河百相" in str(page["title"]) and "qideng:folio" in str(page["body"])
        return page

    def choose(self, dialog, title):
        for a in dialog["actions"]:
            if isinstance(a["label"], str):
                a["label"] = {"text": a["label"]}
        return super().choose(dialog, title)

    def talk(self, dialog, words):
        action = next(a["action"] for a in dialog["actions"] if "说给" in str(a["label"]))
        tag = bytes.fromhex("0a0b0002696400000004") + struct.pack(">4i", *action["additions"]["id"])
        raw = words.encode()
        tag += b"\x08\x00\x05words" + struct.pack(">H", len(raw)) + raw + b"\x00"
        time.sleep(.4)
        self.peer._guard()
        self.peer._send(0x44, _string(action["id"]) + _varint(len(tag)) + tag)

    def pack(self, load):
        assert self.packs.empty()
        cmd(self.peer, "pack")
        k, data = self.packs.get(timeout=10)
        assert k == 0x52 and b"githubusercontent.com/jcs130/" in data
        sha = hashlib.sha1((ROOT / "cloud/release/qideng-folk-26.3.zip").read_bytes()).hexdigest().encode()
        assert sha + b"\x00" in data
        for status in ((3, 4, 0) if load else (1,)):
            self.peer._send(0x32, data[:16] + _varint(status))
        self.peer.wait("灯河百相已启用" if load else "居民资源包未启用")
        return data[:16]


def enter(lab, name="QdCity", count=1, again=False):
    p = yard.base.Citizen(lab, name)
    view = View(p)
    p.start()
    p.wait("首次 /register")
    p.command("folk list")
    p.wait("请先完成账号验证")
    assert view.pages.empty()
    p.login() if again else p.register()
    p.wait("验证通过", 20)
    p.wait("栖灯手册")
    yard.send(lab, "commonscheck", f"COMMONS ready=true verified={count} basic={count} unsafe=0")
    return p, view


def villagers(lab, p, view, custom):
    lab.send("weather clear")
    lab.send("time set 1000")
    lab.send("trail status")
    events = int(re.search(r"tradeEvents=(\d+)", lab.wait("FRONTIER homes="))[1])
    found = {}
    for i, (style, x, y, reward) in enumerate(TOWNS):
        _move(lab, f"{x+.5} {y} 18.5")
        _settled(lab, x, False)
        for j in range(4):
            key = f"r{4*style+j+1:02d}"
            found[key] = _single(lab, "qd_resident_" + key)
            view.check_face(found[key], key, custom)
        for j in range(5):
            key = f"s{style}{j}"
            found[key] = _single(lab, f"qd_worker_{style}_{j}")
            view.check_face(found[key], key, custom)
        _trade(lab, p, view.window, style, reward, events+i+1)
    assert len(set(found.values())) == 27
    print("PASS 27 original bodies, player-shaped skins and three normal trades", flush=True)
    return found


def private(lab, p, view, q, other):
    lab.send("weather clear")
    lab.send("time set 1000")
    _move(lab, "3.5 71 6.5")
    _position(lab, 5)
    yard.send(lab, "tp QdOther 3.5 71 7.5", "Teleported QdOther")
    time.sleep(.7)
    before = stats(lab, "r01")
    cmd(p, "r01")
    card = view.card()
    assert "木槿" in str(card["body"]) and "qideng:folio" in str(card["body"])
    assert "悄悄说" in str(card["actions"]) and "悄悄说" not in str(card["body"]) and not card.get("inputs")
    cmd(p, "detail r01")
    dialog = view.page("木槿")
    assert "words" in str(dialog["inputs"])
    view.talk(dialog, "我喜欢蓝色，能去棚下避雨吗")
    after = until(lab, lambda d: d["private"] > before["private"], "player question from native dialog", 14, "r01")
    if LOCAL:
        assert after["local"] > before["local"], "expected a real local inference"
    cmd(p, "memory r01", "对方喜欢蓝色")
    cmd(q, "memory r01", "还没有交往记录")
    view.talk(dialog, "我喜欢红色")
    time.sleep(.8)
    assert stats(lab)["private"] == after["private"]
    cmd(p, "memory r01", "对方喜欢蓝色")
    print("PASS chosen shelter, reached z", _position(lab, 13), flush=True)
    print("PASS private blue preference, no cross-player leak or stale dialog replay", flush=True)


def stock(lab, x, z):
    row = yard.send(lab, f"data get block {x} 72 {z} Items", "following block data")
    return sum(int(re.search(r"count: (\d+)", item)[1]) for item in re.findall(r"\{[^{}]*\}", row)
               if 'id: "minecraft:white_wool"' in item)


def dock(lab, p, view, found):
    yard.command(p, "go", "驿站抵达 · 百工渡")
    yard.until(lab, yard.active, 25, "authenticated on duty")
    for key in ("flag", "sheep", "ward", "smith", "armor", "cleric", "fletch"):
        body = _single(lab, "qd_pier_" + key)
        view.check_face(body, key, True)
        found[key] = body
    assert len(set(found.values())) == 34
    print("PASS 34 different profile UUID bindings including all seven pier workers", flush=True)
    yard.move(lab, p.name, 40, 20)
    # Only a lab fixture. Real work consumes six, then the social transfer can prepare six more.
    yard.send(lab, "item replace block 33 72 21 container.20 with minecraft:white_wool 12", "Replaced")
    yard.until(lab, lambda d: d["flag"] == 1 and d["sheep"] == 3 and d["bundle"] == 0, 75, "first banner and three shearings")
    white = stock(lab, 33, 21)
    assert white >= 6 and not stock(lab, 43, 19), white
    before = stats(lab, "flag")
    print("before meeting", before, "white", white, flush=True)
    cmd(p, "detail flag")
    page = view.page("锦书")
    view.choose(page, "去找白绒")
    p.wait("已约白绒", 5)
    d = until(lab, lambda data: data["pairs"] > before["pairs"] and data["shared"] > before["shared"],
              "conversation and one physical transfer", 47, "flag")
    assert d["local"] == before["local"] and d["scripts"] >= before["scripts"] + 2
    assert stock(lab, 33, 21) == white - 6
    assert stock(lab, 43, 19) == 6



def controls(lab, p, view):
    # Reference types come from real, unmodified entities in this exact protocol.
    _move(lab, "0.5 71 18.5")
    yard.send(lab, 'summon minecraft:villager 2 71 18 {Tags:["folk_control"],NoAI:1b}', "Summoned")
    yard.send(lab, 'summon minecraft:mannequin 1 71 18 {Tags:["folk_display"]}', "Summoned")
    normal = _single(lab, "folk_control")
    display = _single(lab, "folk_display")
    time.sleep(.6)
    assert view.kinds[display] == 84 and view.kinds[normal] != 84
    assert view.window.entities[normal] not in view.faces
    for tag in ("folk_display", "folk_control"):
        yard.send(lab, "kill @e[tag=" + tag + "]", "Killed")
    print("PASS native Mannequin type 84; unregistered villager untouched", flush=True)


def shops(lab):
    found = set()
    for _, c in chunks(lab.home / "lab/dimensions/minecraft/overworld/entities"):
        for e in c.get("Entities", []):
            if "qd_worker" not in e.get("Tags", []):
                continue
            tag, = [s for s in e["Tags"] if re.fullmatch(r"qd_worker_[0-2]_[0-4]", s)]
            i, j = [int(s) for s in tag.split("_")[-2:]]
            x, _, z = [math.floor(v) for v in e["Pos"]]
            home = (0, -112, 112)[i] + (-16, 16, -16, 0, 16)[j]
            assert tag not in found and abs(x-home) <= 3 and abs(z-(18 if j<2 else 46)) <= 3, (tag, x, z)
            found.add(tag)
    assert len(found) == 15, found
    print("PASS 15 shopkeepers in their own persisted rooms", flush=True)


def gazette(p, view):
    cmd(p, "news")
    issue = str(view.page("灯河镇报")["body"])
    assert issue.count("交接了六团白羊毛") == 1 and "白绒" in issue and "锦书" in issue, issue
    assert not any(term in issue for term in ("蓝色", "QdCity", "QdOther", "喜欢", "p:")), issue
    print("PASS public issue contains real transfer once, no private entry", flush=True)


def check_book(lab, deleted):
    shops(lab)
    with sqlite3.connect((lab.home / "plugins/QidengSociety/diary.sqlite").resolve().as_uri() + "?mode=ro", uri=True) as db:
        rows = db.execute("SELECT actor,peer,interest,favors FROM bonds").fetchall()
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    users = [(a, interest) for a, p, interest, _ in rows if p.startswith("p:")]
    assert users == ([] if deleted else [("r01", "蓝色")])
    assert {(a, b) for a, b, _, f in rows if f > 0} >= {("sheep", "a:flag"), ("flag", "a:sheep")}
    print("PASS durable entries", len(rows), "private rows", len(users), "shepherd and maker credit one another", flush=True)


def revisit(lab, initial):
    p, view = enter(lab, again=True)
    lab.send("weather clear")
    lab.send("time set 1000")
    _move(lab, "3.5 71 6.5")
    _settled(lab, 0, True)
    _position(lab, 5)
    view.check_face(initial["r01"], "r01", False)
    assert _single(lab, "qd_resident_r01") == initial["r01"]
    cmd(p, "memory r01", "对方喜欢蓝色")
    prev = stats(lab)
    cmd(p, "talk 木槿 还记得我喜欢什么颜色吗", re.compile("(?s)(?=.*木槿)(?=.*蓝色)"))
    now = stats(lab)
    assert now["private"] == prev["private"] + 1
    if LOCAL:
        assert now["local"] > prev["local"]
    print("PASS answered a follow-up using a previous boot's preference", flush=True)
    gazette(p, view)
    cmd(p, "forget")
    dialog = view.page("清除居民记忆")
    view.choose(dialog, "确认清除")
    p.wait("已清除居民对你的交往记录")
    cmd(p, "memory", "还没有交往记录")
    yard.command(p, "go", "驿站抵达 · 百工渡")
    yard.until(lab, yard.active, 20, "return to the same quay")
    assert _single(lab, "qd_pier_sheep") != initial["sheep"]
    assert stock(lab, 43, 19) == 6
    assert yard.stats(lab)["placed"] == 0
    print("PASS fresh ephemeral body, no re-seed or duplicate wool after restart", flush=True)
    yard.detach(lab, p)


def clean(lab, extra_private=()):
    for path in (lab.home / "logs").glob("*.log*"):
        with (gzip.open if path.suffix == ".gz" else open)(path, "rb") as f:
            for line in f:
                assert b"/ERROR]" not in line and b"Failed to handle packet" not in line, path.name
                for private in ("我喜欢蓝色", "我喜欢红色", "还记得我喜欢什么颜色吗", *extra_private):
                    assert private.encode() not in line, "private input logged"
    print("PASS clean Paper logs, no private questions", flush=True)

def main():
    args = yard.base.options()
    lab, udp = prepare(args, LOCAL)
    print("FOLK LAB", lab.home.name, flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            p, view = enter(lab)
            uid = view.pack(True)
            controls(lab, p, view)
            found = villagers(lab, p, view, True)
            q, other = enter(lab, "QdOther", 2)
            other.pack(False)
            other.check_face(found["r01"], "r01", False)
            view.check_face(found["r01"], "r01", True)
            private(lab, p, view, q, other)
            dock(lab, p, view, found)
            gazette(q, other)
            cmd(p, "pack off", "已恢复原版人物")
            assert view.packs.get(timeout=5) == (0x51, b"\x01" + uid)
            view.check_face(found["flag"], "flag", False)
            # Keep the main player online through a save while HuskHomes persists
            # the observer's location. Never suppress SQLite errors in clean().
            q.check()
            q.close()
            lab.wait("QdOther left the game", 20)
            lab.peers.remove(q)
            yard.send(lab, "save-all flush", "Saved the game", 40)
            yard.send(lab, "commonscheck", "COMMONS ready=true verified=1 basic=1 unsafe=0")
            yard.detach(lab, p)
            end = stats(lab)
            assert end["pending"] == end["meetings"] == end["packs"] == 0, end
            if not LOCAL:
                # Since qd14 only the player's question goes through Brain.choose.
                # Neighbours use Director.script even when a model is available.
                assert end["local"] == 0 and end["fallback"] == end["private"] == 1, end
                assert end["scripts"] >= 2 and end["shared"] >= 1, end
            print("PASS first boot", end, flush=True)
        check_book(lab, False)
        with lab.run():
            revisit(lab, found)
        check_book(lab, True)
        clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__ == "__main__":
    main()
