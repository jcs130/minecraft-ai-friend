"""Offline handoff checks. Pass --quest for a PyYAML-based sample graph check."""
from __future__ import annotations

import argparse
import csv
import itertools
import hashlib
import io
import json
import zipfile
import re
import subprocess
import tempfile
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify_downloads(directory: Path):
    """Compare the independently downloaded files with the published edition's repository pins."""
    from cloud.release.bundle import PUBLISHED
    from cloud.release.check_update import digest, regular

    # The qd31 server rollout did not replace the published qd29 download set.
    edition = PUBLISHED
    require(re.fullmatch(r"qd[0-9]+[a-z]?", edition), "unrecognized release name")
    manifest = ROOT / "reports" / edition / "public.sha256"
    pins = {}
    for row in manifest.read_text("ascii").splitlines():
        match = re.fullmatch(r"([a-f0-9]{64})  ([A-Za-z0-9][A-Za-z0-9._-]+)", row)
        require(match, "invalid public release entry")
        pin, name = match.groups()
        require(name not in pins, "duplicate public release entry")
        pins[name] = pin
    sums = ROOT / "cloud/release" / f"{edition}.SHA256SUMS"
    require(pins.get("SHA256SUMS") == digest(sums) and f"qideng-paper-26.3-{edition}.zip" in pins,
            "wrong public release manifest")
    for row in sums.read_text("ascii").splitlines():
        pin, name = row.split("  ")
        require(pins.get(name) == pin, "repository and public release disagree on " + name)
    if edition == "qd22":
        require(len(pins) == 9, "expected nine qd22 downloads")
    if edition == "qd29":
        for name in ("qideng-26.3-1.1.0.mrpack", "qideng-closet-1.1.0.jar"):
            require(pins.get(name) == digest(ROOT / "portal/public" / name), "client asset changed: " + name)
        require(len(pins) == 8, "expected eight qd29 downloads")
    for name, pin in pins.items():
        require(digest(regular(directory.absolute(), name)) == pin, "download differs: " + name)
    print(f"OK: {edition} verified {len(pins)} public files")


def verify_archives():
    from agents.verify_world import check_bundle
    from cloud.release.bundle import MODULES, NAME, SKY, WORLD, verify_delta, verify_plugin
    directory = ROOT / "cloud/release"
    expected = {NAME, WORLD, SKY, "qideng-folk-26.3.zip", "qideng-lookbook-26.3.zip"}
    version = json.loads((ROOT / "agents/package.json").read_text("utf8"))["version"]
    require(WORLD == f"cortico-world-qideng-{version}.tgz", "Cortico release version")
    listing = (directory / "SHA256SUMS").read_text("ascii").splitlines()
    tracked = set()
    for line in listing:
        digest, name = line.split("  ")
        require(name in expected, name)
        require(name not in tracked, "duplicate asset")
        tracked.add(name)
        source = directory / name
        require(hashlib.sha256(source.read_bytes()).hexdigest() == digest, name + " checksum")
        if name == WORLD:
            check_bundle(source)
            continue
        with zipfile.ZipFile(source) as z:
            names = set(z.namelist())
            require(len(names) == len(z.namelist()) and z.testzip() is None, name + " contents")
            if name.startswith("qideng-paper-"):
                require(name==NAME and len(MODULES)==14,"current Paper update")
                modules = set(MODULES)
                for module in MODULES:
                    with zipfile.ZipFile(io.BytesIO(z.read(f"plugins/qideng-{module}.jar"))) as plugin:
                        verify_plugin(module,plugin)
                entries = {f"plugins/qideng-{m}.jar" for m in modules} | {"README.md", "LICENSE", "check_update.py", "access.sha256"}
                require(names == entries | {"SHA256SUMS"}, "unexpected Paper bundle files")
                verify_delta({n:z.read(n) for n in entries})
                checks = "".join(f"{hashlib.sha256(z.read(n)).hexdigest()}  {n}\n" for n in sorted(entries))
                require(z.read("SHA256SUMS") == checks.encode("ascii"), "inner SHA256SUMS")
                require(z.read("access.sha256") == (hashlib.sha256(z.read("plugins/qideng-access.jar")).hexdigest()
                        + "\n").encode("ascii"), "Access pin differs from the bundled jar")
                require(z.read("check_update.py") == (directory/"check_update.py").read_bytes().replace(b"\r\n",b"\n"),
                        "unreviewed update checker")
            if name.startswith("qideng-folk-"):
                actors = (ROOT / "society/src/main/resources/people.yml").read_text("utf8")
                keys = set(re.findall(r'^  - "([a-z0-9]+)\|', actors, re.M))
                textures = {f"assets/qideng/textures/entity/resident/{k}.png" for k in keys | {"alia","qiyue"} | {f"buddy{i}" for i in range(6)}}
                art_root = "assets/qideng/textures/folio/"
                plates = keys | {"linxi","suli","vera","mia","barton","allen","west","east"}
                plates |= {f"tab{i}" for i in range(9)}
                folio = {art_root + k + ".png" for k in plates}
                font = "assets/qideng/font/folio.json"
                sys.path.insert(0,str(ROOT/"society"))
                from desk import resources
                desk = resources()
                require(len(desk)==43 and all(z.read(k)==data for k,data in desk.items()), "desk art differs from source")
                entries = json.loads(desk["assets/qideng/font/desk.json"])["providers"]
                require(len(entries)==83 and len({e["chars"][0] for e in entries[:-1]})==82 and
                        len(entries[-1]["advances"])==641 and all(
                            "assets/qideng/textures/"+e["file"][7:] in names for e in entries[:-1]),
                        "missing or overlapping chat icons")
                import stories
                chapters = stories.resources()
                frames = json.loads(chapters["assets/qideng/font/story.json"])["providers"]
                require(len(chapters)==77 and len({e["chars"][0] for e in frames})==76 and
                        all(z.read(k)==raw for k,raw in chapters.items()) and len(set(chapters.values()))==77,
                        "missing, duplicate or mismatched story atlas")
                import stations
                banners = stations.resources()
                require(len(banners)==22 and all(z.read(k)==v for k,v in banners.items()), "guild location art")
                import lacquer
                panels = lacquer.resources()
                rules = json.loads(panels["assets/qideng/font/lacquer.json"])["providers"]
                require(len(panels) == 241 and len(rules) == 241 and
                        all(z.read(k) == raw for k,raw in panels.items()) and
                        len({r["chars"][0] for r in rules[:-1]}) == 240 and
                        [r["height"] for r in rules[:-1]] == [36+9*n for _ in range(5) for n in range(1,25) for half in range(2)]
                        and len(rules[-1]["advances"]) == 641, "five complete translucent panel sets")
                import traveller
                case = traveller.resources()
                glyphs = json.loads(case["assets/qideng/font/companion.json"])["providers"]
                letters = "".join(row for g in glyphs[:-1] for row in g["chars"])
                require(len(case)==110 and len(glyphs)==102 and len(set(letters))==len(letters)==122 and
                        all(chr(0xe000+n+i) in letters for n in (0xc0,0xd0,0xe0) for i in range(9)) and
                        all(z.read(k)==raw for k,raw in case.items()),"companion dashboards, original clothes and inventory")
                require(names == textures | folio | set(desk) | set(chapters) | set(banners) | set(panels) | set(case) | {"pack.mcmeta", font} and
                        len({z.read(k) for k in textures}) == 42, "unexpected resident pack files")
                providers = json.loads(z.read(font))["providers"]
                bitmaps = providers[:-1]
                require(len(bitmaps) == len(folio) == 51 and providers[-1]["type"] == "space" and
                        len({p["chars"][0] for p in bitmaps}) == 51 and
                        all(p["type"] == "bitmap" and p["file"].startswith("qideng:folio/") for p in bitmaps) and
                        {p["file"].replace("qideng:", "assets/qideng/textures/") for p in bitmaps} == folio,
                        "expected one distinct glyph per folio sprite")
                faces = {k:z.read(art_root+k+".png") for k in plates
                         if not k.startswith("tab") and k not in ("west","east")}
                require(len(set(faces.values())) == 40 and all(
                    data == (ROOT / "society/portraits" / (k+".png")).read_bytes()
                    for k,data in faces.items()), "expected the 40 original illustrations")
            if name.startswith("qideng-lookbook-"):
                require(names=={"qideng-lookbook.html","LICENSE"},"unexpected guide files")
                page=z.read("qideng-lookbook.html").decode("utf8")
                require("connect-src 'none'" in page,"guide must run offline")
                data=json.loads(page.split('<script id="data" type="application/json">',1)[1].split("</script>",1)[0])
                require(len(data)==len({r["id"] for r in data})==len({r["texture"] for r in data})==49,"portrait set")
                require(len([r for r in data if r["friend"]])==40 and
                        sum(len(r["poses"]) for r in data)==196,"guide contacts and poses")
    require(tracked == expected, "release set")
    print("OK: 5 verified archives, 14 plugins, 42 ground skins, 49 optional models, offline guide and Cortico World", flush=True)


def verify_west_street():
    for checks in ("continuity.py", "contracts.py"):
        subprocess.run([sys.executable, "-I", "-B", str(ROOT / "guild/it" / checks)], check=True)
    with tempfile.TemporaryDirectory(prefix="qideng-guide-") as work:
        guide = Path(work) / "guide.html"
        subprocess.run([sys.executable, "-I", "-B", "-S", str(ROOT / "guild/preview.py"), str(guide)],
                       check=True)
        with guide.open("rb") as f:
            require(hashlib.file_digest(f, "sha256").hexdigest() ==
                    "7e0172e2b581d170b690a79279998c2614ea9d6add5fccfbade7a152249c02b4",
                    "West Street guide differs from the 64-shot handoff, civic outcomes and four calendars")
        gardens = Path(work) / "qideng-homes-26.3-qd21.html"
        subprocess.run([sys.executable, "-I", "-B", "-S", str(ROOT / "commons/guide.py"), str(gardens)], check=True)
        with gardens.open("rb") as f:
            require(hashlib.file_digest(f, "sha256").hexdigest() ==
                    "b8d476d4353fd2a569f8b565d41da1ccb18f9a0295ebc4da7c8d7275145b153a",
                    "garden guide differs from the 12 approved synthetic-account screenshots and commands")
        subprocess.run([sys.executable, "-I", "-B", "-S", str(ROOT / "portal/client/pack.py"), "--check"], check=True)
        portal = Path(work) / "qideng-portal-26.3-main.1.zip"
        subprocess.run([sys.executable, "-I", "-B", "-S", str(ROOT / "portal/package.py"), str(portal)], check=True)
        with portal.open("rb") as f:
            require(hashlib.file_digest(f, "sha256").hexdigest() ==
                    "ae73dbc7d954aa29f49e085f05bd6eeebddfa2c6b1a5570c99f0f1c746b4eee7",
                    "public portal changed, review the new allowlist, routes, bundle and release")
    print("OK: isolated website, 12 garden scenes, offline guild guide, 40 stores, 80 continuations, 40 collaborations, 76 commissions, 4480 paired routes and 1460 civic days", flush=True)


def verify_bundle():
    verify_archives()
    verify_west_street()
    docs = [ROOT.parents[1] / "SERVER_DEVELOPMENT.md", ROOT / "CORE_PROBE.md", ROOT / "cloud/README.md",
            ROOT / "reports/SHARED_MAIN.md",
            ROOT / "README.md", ROOT / "ACCEPTANCE.md", ROOT / "examples/quest/README.md",
            ROOT / "society/README.md", ROOT / "cloud/release/README.md", ROOT / "reports/QD6.md", ROOT / "reports/QD7.md", ROOT / "reports/QD8.md",
            ROOT / "wardrobe/README.md", ROOT / "reports/QD9.md", ROOT / "cloud/AGENTS-AND-UI.md",
            ROOT / "reports/QD10.md", ROOT / "reports/QD11.md", ROOT / "reports/QD12.md", ROOT / "reports/QD13.md", ROOT / "reports/QD14.md", ROOT / "society/DIRECTOR.md",
            ROOT / "reports/ISLAND_SOCIETY.md", ROOT / "reports/QD15.md", ROOT / "reports/QD16.md", ROOT / "reports/QD17.md", ROOT / "society/FOLIO.md",
            ROOT / "reports/QD18.md", ROOT / "reports/QD19.md", ROOT / "guild/README.md", ROOT / "guild/REPORT.md",
            ROOT / "reports/QD20.md", ROOT / "portal/README.md", ROOT / "guild/COURTYARD.md",
            ROOT / "guild/STUDIO.md", ROOT / "guild/TIDES.md", ROOT / "guild/SITE.md",
            ROOT / "reports/QD21.md", ROOT / "reports/QD21A.md",
            ROOT / "reports/QD22.md", ROOT / "reports/QD22-LIVE.md",
            ROOT / "reports/QD23.md", ROOT / "reports/QD24.md", ROOT / "reports/QD25.md", ROOT / "reports/QD26.md", ROOT / "reports/QD27.md", ROOT / "reports/QD27-LIVE.md",
            ROOT / "reports/QD28.md", ROOT / "reports/QD28-LIVE.md", ROOT / "reports/QD29.md", ROOT / "reports/QD29-LIVE.md",
            ROOT / "reports/QD30.md", ROOT / "reports/QD30-LIVE.md", ROOT / "portal/client/README.md",
            ROOT / "agents/COMPANION.md", ROOT / "wardrobe/COMPANIONS.md",
            *sorted((ROOT / "docs").glob("*.md"))]
    for doc in docs:
        for link in re.findall(r"\]\(([^)]+)\)", doc.read_text("utf-8")):
            if link.startswith(("https://", "#")):
                continue
            require((doc.parent / link.split("#")[0]).exists(), f"{doc.name}: {link}")
    with (ROOT / "docs/releases.csv").open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    hashes = {r["文件 SHA-256"] for r in rows}
    require(len(hashes) == len(rows) == 23, "expected 23 distinct release files")
    require(all(re.fullmatch("[a-f0-9]{64}", h) for h in hashes), "invalid digest")
    require(all(r["发布页"].startswith("https://") for r in rows), "invalid release URL")
    print(f"OK: {len(docs)} documents, {len(rows)} recorded hashes (format only)", flush=True)
    # Start a fresh interpreter so that the demo's assert statements always run.
    subprocess.run([sys.executable, "-I", "-B", str(ROOT / "examples/abilities/decision_demo.py")],
                   check=True)


def verify_quest():
    import yaml

    class StrictLoader(yaml.SafeLoader):
        def construct_mapping(self, node, deep=False):
            result = super().construct_mapping(node, deep=deep)
            require(len(result) == len(node.value), f"duplicate YAML key at {node.start_mark}")
            return result

    def read_yaml(path):
        return yaml.load((ROOT / path).read_text("utf-8"), Loader=StrictLoader)

    read_yaml("examples/abilities/magic-spells.yml")
    read_yaml("examples/abilities/mythic-skills.yml")
    cfg = read_yaml("examples/quest/QuestPackages/qidenglamp/lamp.yml")
    conv = cfg["conversations"]["nightlog"]
    npc, player = conv["NPC_options"], conv["player_options"]
    cond, actions = cfg["conditions"], cfg["actions"]
    require(cfg["actions"]["startlamp"] == "conversation nightlog", "unexpected entry")
    endings = {"end_together": "sharedend", "end_posted": "postend", "end_steward": "signend"}
    routes = {"route_tea", "route_pier"}
    proof = {"heard_tea", "heard_pier"}
    visits, choices, outcomes = set(), set(), set()

    def split(line):
        return [x.strip() for x in line.split(",") if x.strip()]

    def allows(node, tags, items):
        for name in split(node.get("conditions", "")):
            kind, key = cond[name.lstrip("!")].split()
            if kind == "tag":
                ok = key in tags
            else:
                require(kind == "item" and key.endswith(":1"), f"unhandled condition {key}")
                ok = key[:-2] in items
            if ok == name.startswith("!"):
                return False
        return True

    def first(pointers, tags, items):
        for option in split(pointers):
            if allows(npc[option], tags, items):
                return option
        raise ValueError(f"dead end at {pointers!r}, {tags}, {items}")

    for bits in itertools.product([False, True], repeat=3):
        items = {name for name, present in zip(("bread", "line", "sheet"), bits) if present}
        todo = [(first(conv["first"], frozenset(), items), frozenset())]
        seen = set()
        while todo:
            name, tags = todo.pop()
            if (name, tags) in seen:
                continue
            seen.add((name, tags))
            visits.add(name)
            end = set(endings).intersection(tags)
            if end:
                require(len(end) == 1 and len(tags & routes) == 1, "non-exclusive state")
                key = next(iter(end))
                require(name == endings[key] == first(conv["first"], tags, items), "unstable ending")
                require("returned" in tags, "ending before rescue")
                if key == "end_together":
                    require(proof <= tags and "sheet" in items, "hidden ending bypass")
                outcomes.add((next(iter(tags & routes)), key))
                continue
            if name == "pause":
                continue
            valid = [k for k in split(npc[name]["pointers"]) if allows(player[k], tags, items)]
            require(valid, f"no selectable option at {name}")
            for k in valid:
                choices.add(k)
                new = set(tags)
                for a in split(player[k].get("actions", "")):
                    action = actions[a].split()
                    require(len(action) == 3 and action[:2] == ["tag", "add"], f"unsupported {a}")
                    new.add(action[2])
                todo.append((first(player[k]["pointers"], new, items), frozenset(new)))
    require(visits == set(npc) and choices == set(player), "unreachable dialogue")
    require(outcomes == set(itertools.product(routes, endings)), "missing route or ending")
    print(f"OK: {len(visits)} scenes, {len(choices)} choices, 8 inventory sets, {len(outcomes)} routes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quest", action="store_true", help="check the story graph (requires PyYAML 6)")
    parser.add_argument("--downloads", type=Path, help="also verify downloaded release files against reports/<edition>/public.sha256")
    args = parser.parse_args()
    if args.downloads:
        verify_downloads(args.downloads)
    verify_bundle()
    if args.quest:
        verify_quest()
