"""Rebuild and exercise the seven workshops on the private, random-port Paper 26.3 Lab."""
from pathlib import Path
import gzip
import io
import queue
import re
import shutil
import struct
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "commons"), str(ROOT), str(ROOT / "cloud")]
import build
import replay as base
from client import _string, _varint
from life_check import _Window, _single
from sky_verify import chunks, nbt


def setup(args):
    yard = build.build("workshop", args.cache)
    sky = build.build("cloud", args.cache)
    lab, udp = base.setup(args)
    plugins = lab.home / "plugins"
    voice = build.build("skyvoice", args.cache, [sky, plugins / "qideng-voice.jar"])
    for jar in (yard, sky, voice):
        shutil.copy2(jar, plugins)
    config = plugins / "QidengWorkshop" / "config.yml"
    config.parent.mkdir()
    config.write_text("enabled: true\nworld: lab\n", "ascii")
    # Remove stale repository association metadata from the Lab copy only (never the shared cache).
    for pattern in ("_remote.repositories", "*.lastUpdated", "resolver-status.properties"):
        for marker in (lab.home / "libraries").rglob(pattern):
            marker.unlink()
    assert len(list(plugins.glob("*.jar"))) == 17
    return lab, udp


def send(lab, command, pattern="Test passed", seconds=20):
    return base.test(lab, command, pattern, seconds)


def move(lab, who, x, z):
    send(lab, f"tp {who} {x}.5 72 {z}.5", "Teleported " + who)
    time.sleep(.45)


def command(p, action, message):
    time.sleep(.36)
    p.command("workshop" + (" " + action if action else ""))
    p.wait(message, 25)


def stats(lab):
    line = send(lab, "workshop", "YARD ready=.*blocked=")
    data = {k: int(v) if v.isdigit() else v for k, v in re.findall(r"(\w+)=(\w+)", line)}
    assert data["blocked"] == "false", line
    return data


def until(lab, condition, timeout, label):
    end = time.monotonic() + timeout
    while True:
        for peer in lab.peers:
            peer.check()
        data = stats(lab)
        if condition(data):
            print("PASS", label, " ".join(f"{k}={v}" for k, v in data.items()), flush=True)
            return data
        if time.monotonic() >= end:
            raise TimeoutError((label, data))
        time.sleep(.8)


def active(d):
    return d["active"] == "true" and d["workers"] == 7 and d["flock"] == 3


def require_count(lab, selector, count):
    line = send(lab, "execute if entity " + selector, "Test (passed|failed)")
    if not (("Test failed" in line) if not count else re.search(r"Test passed.*\b" + str(count) + r"\s*$", line)):
        raise AssertionError(("entity count", selector, count, line))


class Pages:
    """Observe only vanilla entity tracking, menu opens and native dialogs. No chat capture."""
    def __init__(self, peer):
        self.peer = peer
        self.window = _Window()
        self.pages = queue.Queue()
        self.receive = peer._receive
        peer._receive = self.observe
        self.sequence = 102

    def observe(self, ident, buf):
        if self.peer.phase == "play":
            if ident in (1, 0x3C):
                self.window.accept(ident, io.BytesIO(buf.getvalue()[buf.tell():]))
            if ident == 0x8F:
                self.pages.put(buf.getvalue()[buf.tell():])
        return self.receive(ident, buf)

    def page(self, expected):
        wire = self.pages.get(timeout=10)
        # Direct holder followed by nameless network NBT. Restore an empty root name for the MCA reader.
        assert wire[:2] == b"\x00\x0a"
        d = nbt(wire[1:2] + bytes(2) + wire[2:])
        assert d["type"] == "minecraft:multi_action" and not d["pause"]
        assert expected in str(d["title"]) + str(d["body"]) + str([x["label"] for x in d["actions"]]), expected
        return d

    def open(self, cmd, expected):
        time.sleep(.36)
        self.peer.command("workshop" + (" " + cmd if cmd else ""))
        return self.page(expected)

    def choose(self, d, text):
        # Respond with just the callback id from that player's visible native button.
        options = [x for x in d["actions"] if text in x["label"]["text"]]
        assert len(options) == 1, (text, [x["label"] for x in d["actions"]])
        action = options[0]["action"]
        assert action["type"] == "minecraft:dynamic/custom" and action["id"] == "paper:dialog_click_callback"
        tag = bytes.fromhex("0a0b0002696400000004") + struct.pack(">4i", *action["additions"]["id"]) + b"\x00"
        time.sleep(.3)  # allow the next Paper tick to register the visible buttons
        self.peer._guard()
        self.peer._send(0x44, _string(action["id"]) + _varint(len(tag)) + tag)

    def block(self, x, z, face, expected):
        time.sleep(.4)
        self.sequence += 1
        pos = (x << 38) | (z << 12) | 72
        hit = struct.pack(">QBfff??", pos, face, 1. if face == 5 else 0., .5, .5, False, False)
        self.peer._send(0x42, b"\0" + hit + _varint(self.sequence))
        return self.page(expected)


def set_hand(lab, p, what):
    send(lab, "item replace entity QdCity hotbar.6 with minecraft:" + what, "Replaced|item|slot|Removed")
    p._send(0x36, struct.pack(">h", 6))
    time.sleep(.35)


def menus(lab, p, q, ui):
    move(lab, p.name, 35, 17)
    move(lab, q.name, 36, 17)
    until(lab, lambda d: d["ward_seconds"] > 3500, 15, "emerald paid at lectern")
    worker = _single(lab, "qd_pier_ward")
    ui.window.click(p, worker, False)
    p.wait("潜行右键查看工单")
    time.sleep(.4)
    ui.window.click(p, worker, True)
    d = ui.page("图书管理员")
    p._send(0x2B, b"\0")
    ui.choose(d, "小憩三分钟")
    d = ui.page("立即复工")
    command(q, "ward resume", "正有人调整")
    ui.choose(d, "立即复工")
    d = ui.page("小憩三分钟")
    ui.choose(d, "交还工单")
    p.wait("已离开知微")
    command(q, "ward resume", "已接单")
    command(q, "ward done", "已离开知微")
    command(q, "cleric heal strong vat", "请到兰芷")
    set_hand(lab, p, "emerald 2")
    d = ui.block(33, 18, 5, "百工公仓")
    ui.choose(d, "捐 1 份")
    stale = ui.page("确认捐料")
    set_hand(lab, p, "stone")
    ui.choose(stale, "确认捐入")
    p.wait("主手物品变了")
    set_hand(lab, p, "emerald 2")
    d = ui.block(33, 18, 5, "绿宝石×2")
    ui.choose(d, "捐 1 份")
    confirmation = ui.page("确认捐料")
    ui.choose(confirmation, "确认捐入")
    p.wait("收到了 绿宝石 × 1")
    ui.choose(confirmation, "确认捐入")
    ui.block(33, 18, 5, "绿宝石×3")
    send(lab, "execute if items entity QdCity weapon.mainhand emerald")
    assert ui.window.menu is None
    print("PASS real 0x1A normal/sneak, 0x8F native dialog, 0x44 callback, barrel, one-use, hand recheck, editor lock", flush=True)


def drill(lab, p, q, ui):
    move(lab, p.name, 38, 16)
    move(lab, q.name, 39, 25)
    ready = until(lab, lambda d: d["hands"] == 3 and d["quiver"] == 8 and d["dyed"] == 16, 60, "three escorts and 16 arrows")
    assert ready["doses"] == 1 and ready["batches"] == 1
    d = ui.block(38, 18, 2, "敲钟开练")
    ui.choose(d, "敲钟开练")
    p.wait("南场开练")
    command(p, "drill", "演练进行中")
    until(lab, lambda d: d["round"] == "FIELD" and d["hits"] >= 1 and d["marked"] >= 1, 23, "live projectile hit")
    require_count(lab, "@e[tag=qd_pier_drill]", 2)
    d = until(lab, lambda d: d["round"] == "IN", 26, "rivals cleared")
    assert d["hits"] > 0 and d["hits"] <= d["shots"] and d["healed"] > 0
    assert d["quiver"] == 8 - d["tipped"] and d["tipped"] <= d["shots"]
    require_count(lab, "@e[tag=qd_pier_drill]", 0)
    line = send(lab, "data get entity QdOther Health", "QdOther has the following entity data")
    assert "20.0f" in line, "bystander took damage"
    until(lab, lambda d: d["round"] == "BERTH" and d["mended"] >= 1, 36, "return and mend")
    assert ui.window.menu is None


def orders(lab, p, ui):
    move(lab, p.name, 41, 11)
    command(p, "cleric night strong vat", "工单选项无效")
    d = ui.open("cleric", "选药方")
    ui.choose(d, "选药方")
    first = ui.page("夜视")
    ui.choose(first, "下一页")
    second = ui.page("织网")
    assert len(first["actions"]) + len(second["actions"]) - 4 == 19
    ui.choose(second, "上一页")
    ui.choose(ui.page("治疗"), "治疗")
    heat = ui.page("荧石强化")
    assert "红石延时" not in str(heat["actions"])
    ui.choose(heat, "荧石强化")
    ui.choose(ui.page("第三步"), "装瓶")
    ui.page("治疗")
    until(lab, lambda d: d["batches"] >= 2 and d["formula"] == "HEAL" and d["healing"] > 0, 95, "strong healing bottle")
    d = ui.open("cleric stock", "治疗Ⅱ药水")
    send(lab, "clear QdCity", "Removed")
    time.sleep(.4)
    ui.choose(d, "领取")
    p.wait("已领取一份")
    send(lab, "execute if items entity QdCity weapon.mainhand potion")
    ui.open("cleric stock", "冷却")
    command(p, "cleric slow plain vat", "已接单")
    move(lab, p.name, 35, 11)
    command(p, "smith axe", "已接单")
    until(lab, lambda d: "iron_axe" in send(lab, "data get entity @e[tag=qd_pier_porter,limit=1] equipment.mainhand",
        "following entity data|No elements"), 24, "change to axe")
    raw = send(lab, "data get block 33 72 10 Items", "following block data")
    command(p, "smith sword", "已接单")
    until(lab, lambda d: "iron_sword" in send(lab, "data get entity @e[tag=qd_pier_porter,limit=1] equipment.mainhand",
        "following entity data|No elements"), 24, "restore original")
    again = send(lab, "data get block 33 72 10 Items", "following block data")
    assert raw.split("block data:")[-1] == again.split("block data:")[-1]
    move(lab, p.name, 41, 20)
    d = ui.open("flag", "选择纹样")
    ui.choose(d, "选择纹样")
    d = ui.page("发光")
    assert len(d["actions"]) == 12
    ui.choose(d, "发光")
    ui.page("期望 发光")
    print("PASS 19 formulas, legal modifiers, bottled product, stock payout, no-cost re-equip, 11 patterns", flush=True)


def detach(lab, *players):
    for p in players:
        p.check()
        p.close()
        lab.peers.remove(p)
    send(lab, "list", "There are 0 of a max", 20)
    until(lab, lambda d: d["active"] == "false", 14, "yard empty")
    require_count(lab, "@e[tag=qd_pier]", 0)
    send(lab, "save-all flush", "Saved the game", 45)


def inspect(lab):
    world = lab.home / "lab/dimensions/minecraft/overworld"
    bins = {}
    flag = None
    for coord, data in chunks(world / "region"):
        if coord not in ((2, 0), (2, 1)):
            continue
        for tile in data["block_entities"]:
            tags = tile.get("PublicBukkitValues", {})
            job = tags.get("qidengworkshop:station")
            if job:
                assert tile["id"] == "minecraft:barrel" and job not in bins
                bins[job] = tags
            if (tile["x"], tile["y"], tile["z"]) == (43, 72, 22):
                flag = tile
    assert len(bins) == 7 and flag and flag["id"] == "minecraft:banner"
    assert len(flag["patterns"]) == bins["flag"]["qidengworkshop:layers"] > 0
    assert bins["flag"]["qidengworkshop:goal"] == "GLOW"
    for _, data in chunks(world / "entities"):
        assert all("qd_pier" not in mob.get("Tags", []) for mob in data.get("Entities", []))
    print("PASS stopped-world MCA has seven bound barrels, actual patterned banner, no persistent actors", flush=True)
    return bins["ward"]["qidengworkshop:until"]


def main():
    args = base.options()
    lab, udp = setup(args)
    try:
        with lab.run():
            base.voice.check_udp(lab.proc.pid, udp)
            send(lab, "sky status", "SKY ready=true key=qideng:sky npcs=6")
            p = base.enter(lab)
            ui = Pages(p)
            command(p, "smith sword", "请到砺川")
            d = ui.open("", "七行工坊簿")
            ui.choose(d, "前往东桥")
            p.wait("驿站抵达 · 百工渡", 25)
            d = until(lab, active, 25, "authenticated visitor and pier")
            assert d["placed"] > 850
            lab.send("time set noon")
            send(lab, "execute if block 37 72 5 air")
            send(lab, "execute if block 38 72 18 bell")
            send(lab, "execute if block 43 72 12 water_cauldron")
            q = base.enter(lab, "QdOther", count=2)
            menus(lab, p, q, ui)
            drill(lab, p, q, ui)
            orders(lab, p, ui)
            d = until(lab, lambda d: d["plates"] == 12 and d["layers"] >= 1
                      and d["goal"] == "GLOW" and d["bundle"] == 0, 350, "first real two-minute pattern")
            assert d["stalled"] == 0 and d["wool"] >= 6 and d["rounds"] >= 4
            assert d["reconciled"] == 0, "untracked wear on the escort body"
            assert all(d[k] > 0 for k in ("smith", "armor", "cleric", "fletch", "ward", "flag", "sheep"))
            assert d["pulses"] > 100 and d["ward_seconds"] > 2800
            command(p, "status", "守渡队")
            detach(lab, p, q)
        key = inspect(lab)
        with lab.run():
            before = stats(lab)
            assert before["active"] == "false" and before["placed"] == 0
            p = base.enter(lab, again=True)
            command(p, "go", "驿站抵达 · 百工渡")
            recovered = until(lab, active, 25, "restart and re-authentication")
            assert recovered["placed"] == 0 and recovered["hands"] == 3 and recovered["plates"] == 12
            assert recovered["layers"] >= 1 and recovered["ward_seconds"] < d["ward_seconds"]
            assert recovered["ward"] == 0 and recovered["goal"] == "GLOW"
            require_count(lab, "@e[type=villager,tag=qd_pier]", 7)
            require_count(lab, "@e[type=sheep,tag=qd_pier]", 3)
            require_count(lab, "@e[tag=qd_pier_diver]", 1)
            command(p, "status", "守渡队")
            detach(lab, p)
        assert key == inspect(lab), "reconnect renewed a paid ward"
    finally:
        base.assert_clean(lab)
        for path in (lab.home / "logs").glob("*.log*"):
            with (gzip.open if path.suffix == ".gz" else open)(path, "rb") as f:
                assert not any(b"/ERROR]" in line or b"YARD suspended" in line for line in f), path.name
    print("PASS workshop, 17 plugins, two separate starts, no credential logs", flush=True)


if __name__ == "__main__":
    main()
