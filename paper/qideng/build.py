"""Pinned Paper API, no build services, JDK 25 + Python 3.10+."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
PILOT = ROOT.parent / "integrations/qiandeng-hud-pilot"
SCHEMATIC = ROOT.parents[1] / "assets/cloud-city/qiandeng-v3.schem"
PAPER = "7b1ede07ecd07adea3b6fa1f6438a4e05c9ad7884306f9f91529e702be66c425"
VANILLA = "d052f14d7a173734fba553711e5b570162e2f2a313267ee31a21b975a679be64"
PAPER_URL = f"https://fill-data.papermc.io/v1/objects/{PAPER}/paper-26.3-277.jar"
VANILLA_URL = "https://piston-data.mojang.com/v1/objects/33680f5f2ac32864d6d7cf5e56a705fdb3e05f4c/server.jar"


def jdk(name):
    return str(Path(os.environ["JAVA_HOME"]) / "bin" / name) if "JAVA_HOME" in os.environ else name


def fetch(file, url, digest):
    if not file.exists():
        file.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(url, headers={"User-Agent": "QidengLab/1 (https://github.com/jcs130/minecraft-ai-friend)"})
        with urllib.request.urlopen(req, timeout=120) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"download hash mismatch: {file.name}")
        file.write_bytes(data)
    if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError(f"local hash mismatch: {file.name}")
    return file


def prepare(cache):
    paper = fetch(cache / "paper-26.3-277.jar", PAPER_URL, PAPER)
    vanilla = fetch(cache / "cache/mojang_26.3.jar", VANILLA_URL, VANILLA)
    return paper, vanilla


def build(module="core", cache=ROOT / ".lab", extra=()):
    pilot_check = module == "pilot-check"
    source = ROOT / ("cloud" if pilot_check else module) / "src/main"
    if not source.is_dir() or source.resolve().parents[2] != ROOT:
        raise ValueError("unknown module")
    paper, vanilla = prepare(cache)
    target = source.parents[1] / "build"
    target.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target) as tmp:
        work = Path(tmp)
        # Public compile dependencies only. No mapped server internals.
        libs = []
        for archive in (paper, vanilla):
            with zipfile.ZipFile(archive) as bundle:
                for path in sorted(bundle.namelist()):
                    if path.startswith("META-INF/libraries/") and path.endswith(".jar"):
                        jar = work / Path(path).name
                        if not jar.exists():
                            jar.write_bytes(bundle.read(path))
                            libs.append(jar)
        classes = work / "out"
        sources = sorted((source / "java").rglob("*.java")) + [ROOT / "shared/city/qideng/session/Session.java"]
        if module in ("agents", "wardrobe", "cloud"):
            sources.append(ROOT / "shared/city/qideng/ui/Traveller.java")
        if module in ("commons", "society", "agents", "wardrobe", "cloud"):
            sources.append(ROOT / "shared/city/qideng/ui/Painted.java")
            sources.append(ROOT / "shared/city/qideng/ui/Desk.java")
            sources.append(ROOT / "shared/city/qideng/ui/Glaze.java")
        # Compile against the optional service, never shade its class into a provider.
        if module == "commons":
            # Compile only. The server must register the actual Residents handler list.
            sources.append(ROOT / "residents/src/main/java/city/qideng/residents/ResidentSpeechEvent.java")
        if module == "agents":
            sources.append(ROOT / "commons/src/main/java/city/qideng/commons/GardenCare.java")
        if module in ("agents", "society", "wardrobe"):
            sources.append(ROOT / "commons/src/main/java/city/qideng/commons/Correspondents.java")
        if module == "cloud":
            sources += [PILOT / "src" / f for f in ("HubStore.java", "ContentRegistry.java")]
        if pilot_check:
            sources = sorted((PILOT / "src").glob("*.java"))
            if len(sources) < 16:
                raise ValueError("missing upstream Pilot classes")
            # Only the isolated harness gets the receipt fixture. It never ships in the plugin.
            sources.extend((source / "java/org/qiandengji/hudpilot/SavedRecycleReceipt.java",
                            ROOT / "cloud/tests/RecycleProof.java"))
            packets = "packetevents-spigot-2.15.1.jar"
            extra = [fetch(cache / packets, "https://cdn.modrinth.com/data/HYKaKraK/versions/qayhOCO2/" + packets,
                           "7574f06ce5bbe2fc6c342c220465eeba4bae95b1aa9765d7ae2c636f370ddd53")]
        classpath = os.pathsep.join(map(str, [*libs, *extra]))
        args = ["--release", "25", "-encoding", "UTF-8", "-proc:none", "-d", classes,
                "-cp", classpath, *sources]
        argfile = work / "args"
        argfile.write_text("\n".join('"' + str(x).replace("\\", "/") + '"' for x in args), "utf-8")
        subprocess.run([jdk("javac"), "-version"], check=True)
        subprocess.run([jdk("javac"), "@" + str(argfile)], check=True)
        if pilot_check:
            # Exercise upstream tests without loading its single-world plugin or starting network services.
            runner = work / "test_args"
            cp = os.pathsep.join([str(classes), classpath])
            runner.write_text('-cp\n"' + cp.replace("\\", "/") + '"\n', "utf-8")
            for test in ("HubStore", "EquipmentEngine", "RecycleProof"):
                subprocess.run([jdk("java"), "-Djava.io.tmpdir=" + str(work), "@" + str(runner),
                                "org.qiandengji.hudpilot." + test, str(PILOT / "content.yml")], check=True)
            legacy, preview = work / "source.zip", work / "preview.zip"
            subprocess.run([jdk("java"), "-Djava.awt.headless=true", "@" + str(runner),
                            "org.qiandengji.hudpilot.HudPackGenerator", str(legacy)], check=True)
            subprocess.run([sys.executable, "-B", str(PILOT / "pack26.py"), str(legacy), str(preview)], check=True)
            subprocess.run([jdk("jar"), "--validate", "--file", str(preview)], check=True)
            preview.replace(target / "qiandeng-vfx-preview.zip")
            print("PASS compiled", len(sources), "Pilot and receipt check sources with PacketEvents 2.15.1", flush=True)
            return
        name = "qideng-" + module + ".jar"
        with zipfile.ZipFile(work / name, "w") as out:
            for root in [classes, source / "resources"]:
                for item in sorted(root.rglob("*"), key=lambda p: p.relative_to(root).as_posix().lower()):
                    if item.is_file():
                        raw = item.read_bytes()
                        if root == classes and module in ("agents", "society", "wardrobe") and item.relative_to(root).as_posix().startswith(
                                ("city/qideng/commons/Correspondents", "city/qideng/commons/GardenCare")):
                            continue
                        if root == classes and module == "commons" and item.relative_to(root).as_posix().startswith(
                                "city/qideng/residents/"):
                            continue
                        if root != classes:
                            raw = raw.replace(b"\r\n", b"\n")
                        entry = zipfile.ZipInfo(item.relative_to(root).as_posix())
                        entry.create_system = 0  # keep hashes identical across Windows and POSIX
                        out.writestr(entry, raw)
            if module == "agents":
                # One reviewed survival catalogue for hosted players and companions.
                from agents.host.recipes import BOOK
                rows = []
                for plan in BOOK.values():
                    cells = ["-"] * 9
                    for ingredient, positions in plan.arrange(3).items():
                        for pos in positions:
                            cells[pos-1] = ingredient.removeprefix("minecraft:")
                    rows.append(" ".join([plan.item.removeprefix("minecraft:"),str(plan.amount),*cells]))
                entry = zipfile.ZipInfo("companions.recipes")
                entry.create_system = 0
                out.writestr(entry, ("\n".join(rows)+"\n").encode("ascii"))
                # Derive only routing keys and descriptions. No embeddings, digest list or local paths.
                from cloud.speech.server import catalog, resolve
                roles, branches, _ = catalog()
                lines = []
                for row in (ROOT / "cloud/speech/cast.tsv").read_text("utf8").splitlines()[1:]:
                    key, sex, age, alias, job, shop, _ = row.split("\t")
                    if key == "-":
                        key = f"{shop}_{branches[shop].index(alias):x}"
                    if resolve(key, roles, branches) != alias:
                        raise ValueError("bad companion voice assignment")
                    lines.append("\t".join((key,sex,age,job)))
                entry = zipfile.ZipInfo("companions.voices")
                entry.create_system = 0
                out.writestr(entry, ("\n".join(lines)+"\n").encode("utf8"))
            if module == "skyvoice":
                for resource in ("server.py", "cast.tsv"):
                    entry = zipfile.ZipInfo(resource)
                    entry.create_system = 0
                    out.writestr(entry, (ROOT / "cloud/speech" / resource).read_bytes().replace(b"\r\n", b"\n"))
            if module == "cloud":
                raw = SCHEMATIC.read_bytes()
                if hashlib.sha256(raw).hexdigest() != "44dd2468b161e8e0029c5b6a86fbf5174259f21b61932966518a89e8533d1be7":
                    raise ValueError("unexpected v3 island asset")
                for resource, data in [(SCHEMATIC.name, raw), ("content.yml", (PILOT / "content.yml").read_bytes().replace(b"\r\n", b"\n"))]:
                    entry = zipfile.ZipInfo(resource)
                    entry.create_system = 0
                    out.writestr(entry, data)
        (work / name).replace(target / name)
    print(name, hashlib.sha256((target / name).read_bytes()).hexdigest(), flush=True)
    return target / name


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("module", nargs="?", default="core")
    parser.add_argument("--cache", type=Path, default=ROOT / ".lab")
    parser.add_argument("--extra", type=Path, action="append", default=[])
    a = parser.parse_args()
    build(a.module, a.cache.resolve(), a.extra)
