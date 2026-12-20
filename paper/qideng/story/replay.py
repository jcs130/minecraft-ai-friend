"""Exercise the unmodified lamp quest through six ordinary 26.3 protocol clients."""
from pathlib import Path
from contextlib import closing
import re
import shutil
import sqlite3
import struct
import sys
import time
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from lab import Client, Lab, ROOT, options
from build import fetch
from client import _readint, _varint


def download(cache):
    filename = "BetonQuest-3.3.0.jar"
    return fetch(cache / filename,
                 "https://cdn.modrinth.com/data/uVhukxY9/versions/GevYWxIb/" + filename,
                 "b4bd53d9c04138cd7a4b245c22b4dcccee162b52939a2cc5702563869584d508")


def configure(plugins, jar):
    with zipfile.ZipFile(jar) as bundle:
        config = bundle.read("config.yml").decode("utf-8")
    config = config.replace("updater:\n  enabled: true", "updater:\n  enabled: false")
    config = config.replace("  automatic: true", "  automatic: false")
    if "updater:\n  enabled: false" not in config:
        raise ValueError("unexpected updater defaults")
    (plugins / "bStats").mkdir()
    (plugins / "bStats/config.yml").write_text("enabled: false\n", "ascii")
    (plugins / "faststats").mkdir()
    (plugins / "faststats/config.properties").write_text("enabled=false\n", "ascii")
    bq = plugins / "BetonQuest"
    shutil.copytree(ROOT / "examples/quest/QuestPackages", bq / "QuestPackages")
    (bq / "config.yml").write_text(config, "utf-8")


def setup(args):
    jar = download(args.cache)
    lab = Lab(args, [jar])
    configure(lab.home / "plugins", jar)
    return lab


class Reader(Client):
    def __init__(self, port, name, route, end):
        super().__init__(port, name)
        self.route = route
        self.end = end
        self.menu = None
        self.state = None
        self.answers = {}
        self.lines = []

    def _receive(self, ident, buf):
        if self.phase == "play":
            frame = buf.getvalue()
            if ident == 60 and "南桥夜航簿".encode() in frame:
                self.menu = _readint(buf)
            elif ident == 18 and _readint(buf) == self.menu and "第七盏灯不亮".encode() in frame:
                self.state = _readint(buf)
            elif ident == 124:
                text = frame.decode("utf-8", errors="ignore")
                click = re.search(r"/betonquestanswer [0-9a-f-]{36}", text)
                if click:
                    self.answers[text] = click[0]
                self.lines.append(text)
        super()._receive(ident, buf)

    def click(self):
        # Left-click slot 4; no client-side item changes and an empty cursor.
        self._send(18, _varint(self.menu) + _varint(self.state) + struct.pack(">hbbbb", 4, 0, 0, 0, 0))
        self.menu = self.state = None

    def choose(self, marker):
        selected, = [cmd for label, cmd in self.answers.items() if marker in label]
        self.answers.clear()
        self.lines.clear()
        self.command(selected)

    def has(self, text):
        return any(text in line for line in self.lines)

    def offered(self, text):
        return any(text in line for line in self.answers.copy())


CASES = [
    ("QdTea", "tea", "posted"), ("QdOther", "pier", "posted"),
    ("QdNear", "tea", "steward"), ("QdFar", "pier", "steward"),
    ("QdCity", "tea", "together"), ("QdGrowth", "pier", "together"),
]
ROUTE = {"tea": "先到茶摊", "pier": "先找修灯"}
PROOF = {"tea": "给青禾看面包，问她", "pier": "用线比一比"}
ASK = {"tea": "带着线请小乔", "pier": "给青禾看面包，听她"}
PROPOSE = {"posted": "提议为所有人", "steward": "我来守夜", "together": "请两位证人"}
CONFIRM = {"posted": "把航图交给孩子", "steward": "在空栏里签名", "together": "把伙伴的爪印"}
ENDING = {"posted": "人人识路", "steward": "一人一灯", "together": "七家夜饭"}


def expect(group, predicate, label, timeout=6):
    until = time.monotonic() + timeout
    while True:
        for p in group:
            p.check()
        missing = [p.name for p in group if not predicate(p)]
        if not missing:
            return
        if time.monotonic() > until:
            raise AssertionError(f"{label} failed for {missing}")
        time.sleep(.05)


def reopen(group):
    for p in group:
        p.lines.clear()
        p.answers.clear()
        p.command("qdlamp")
    expect(group, lambda p: p.menu is not None and p.state is not None, "menu and book")
    for p in group:
        p.click()


def pick(group, marker):
    def target(p):
        return marker(p) if callable(marker) else marker
    expect(group, lambda p: p.offered(target(p)), "offered choice")
    time.sleep(.7)  # pace ordinary-player commands on the standard server
    for p in group:
        p.choose(target(p))


def join(lab):
    for name, route, end in CASES:
        lab.peers.append(Reader(lab.port, name, route, end).start())
    lab.send("list")
    lab.wait("6 of a max of 8 players online")
    return lab.peers


def story(lab):
    lab.send("bq reload")
    lab.wait("9 Actions, .*11 Conditions, 1 Conversation, .*4 Items, .*1 Menu, 1 Menu Item, .*1 packages")
    lab.wait("Configuration reloaded!")
    players = join(lab)
    reopen(players)
    pick(players, lambda p: ROUTE[p.route])
    expect(players, lambda p: p.offered("合上夜航簿") and len(p.answers) == 1, "empty pocket")
    pick(players, "合上夜航簿")
    expect(players, lambda p: p.has("夹进书页"), "pause")
    for material in ("bread", "string"):
        lab.send(f"give @a minecraft:{material} 1")
    for p in players:
        if p.end != "together":
            lab.send(f"give {p.name} minecraft:paper 1")
    time.sleep(.9)
    reopen(players)
    pick(players, lambda p: PROOF[p.route])
    pick(players, "和伙伴回桥头")
    pick(players, "照公会告示")
    expect(players, lambda p: p.has("火星刚跳起来"), "warning")
    pick(players, "再和伙伴核对航图")
    expect(players, lambda p: p.has("你沿着桥栏"), "chart")
    pick(players, "留下六盏灯")
    pick(players, "回到公会")
    expect(players, lambda p: p.offered("合上夜航簿") and p.offered(ASK[p.route])
           and not p.offered(PROPOSE["together"]), "one witness cannot unlock rotation")
    print("P4 PASS menus, both starts, empty pockets, proof, correction, chart, witness gate", flush=True)
    pick(players, "帮我核对轮值")
    pick(players, "回到公会")
    pick(players, PROPOSE["posted"])
    pick(players, "回到公会")  # back out of the first confirmation
    pick(players, PROPOSE["steward"])
    pick(players, "回到公会")
    shared = [p for p in players if p.end == "together"]
    pick(shared, lambda p: ASK[p.route])
    pick(shared, "回到公会")
    expect(shared, lambda p: p.offered("合上夜航簿") and not p.offered(PROPOSE["together"])
           and not p.offered(ASK[p.route]), "two witnesses but no paper")
    pick(shared, "合上夜航簿")
    expect(shared, lambda p: p.has("夹进书页"), "pause before reconnect")
    for p in shared:
        p.close()
        lab.wait(p.name + " lost connection:")
        players.remove(p)
    lab.send("list")
    lab.wait("4 of a max of 8 players online")
    resumed = []
    for p in shared:
        peer = Reader(lab.port, p.name, p.route, p.end).start()
        players.append(peer)
        resumed.append(peer)
        lab.send(f"give {peer.name} minecraft:paper 1")
    time.sleep(.7)
    reopen(resumed)
    expect(resumed, lambda p: p.has("五 · 谁来守桥") and p.offered(PROPOSE["together"]),
           "resume hearing after reconnect")
    print("P4 PASS no-paper gate and two mid-story reconnects", flush=True)
    pick(players, lambda p: PROPOSE[p.end])
    pick(players, lambda p: CONFIRM[p.end])
    expect(players, lambda p: p.has("终章 · " + ENDING[p.end]), "personal ending")
    for p in players:
        lab.send(f"data get entity {p.name} Inventory")
        inventory = lab.wait(p.name + " has the following entity data:")
        items = re.findall(r'id: "minecraft:(\w+)", count: (\d+)', inventory)
        if sorted(items) != [("bread", "1"), ("paper", "1"), ("string", "1")]:
            raise AssertionError("unexpected inventory after ending")
    print("P4 PASS 6 personal endings, both confirmation reversals, 18 proof stacks retained", flush=True)


def tags(lab):
    path = lab.home / "plugins/BetonQuest/database.db"
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
        data = conn.execute("""
            SELECT p.playerID, t.tag FROM betonquest_player p
            JOIN betonquest_tags t ON p.active_profile = t.profileID
            WHERE t.tag LIKE 'qidenglamp>%'
        """).fetchall()
        actual = {(player, tag.removeprefix("qidenglamp>")) for player, tag in data}
        expected = set()
        for name, route, end in CASES:
            wanted = {"route_" + route, "heard_" + route, "returned", "end_" + end}
            if end == "together":
                wanted.update(("heard_tea", "heard_pier"))
            expected.update((str(Client(0, name).uuid), tag) for tag in wanted)
        if actual != expected or len(data) != len(expected):
            raise AssertionError("unexpected, absent or crossed tags")
        print(f"P4 PASS {len(data)} exact persistent tags, one ending per profile", flush=True)


if __name__ == "__main__":
    lab = setup(options())
    with lab.run():
        story(lab)
    tags(lab)
    with lab.run():
        players = join(lab)
        reopen(players)
        expect(players, lambda p: p.has("终章 · " + ENDING[p.end]) and not p.answers, "reread")
        print("P4 PASS personal endings after restart", flush=True)
    tags(lab)
