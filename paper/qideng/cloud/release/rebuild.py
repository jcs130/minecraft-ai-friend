"""Rebuild the qd31 branch candidate and compare it against the checked-in files.

Run in an independent checkout. Outputs go to module/build only. Never pass a
server directory. Like build.py, a missing compile dependency is downloaded
with its original pinned hash. No players, running server or private map needed.
"""
import argparse
from hashlib import sha256
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
import build
from access import accounts
from cloud.release.bundle import GUIDE, MODULES, NAME
from commons import install
from voice import replay


def compile_plugins(cache):
    svc = build.fetch(cache / replay.SVC_NAME, replay.SVC_URL, replay.SVC_SHA)
    _, packets, access = accounts.artifacts(cache)
    permission, *_ = install.ARTIFACTS
    path, pin = permission
    api = build.fetch(cache / Path(path).name, "https://cdn.modrinth.com/data/" + path, pin)
    jars = {"access": access}

    def compile_plugin(module, *deps):
        jars[module] = build.build(module, cache, [jars[d] if isinstance(d, str) else d for d in deps])

    for single in ("core", "residents", "growth", "frontier", "workshop", "cloud"):
        compile_plugin(single)
    compile_plugin("commons", api)
    compile_plugin("voice", "residents", svc)
    compile_plugin("skyvoice", "cloud", "voice")
    compile_plugin("agents", "residents", "growth", "voice")
    compile_plugin("society", packets, "residents", "frontier", "workshop", "voice", "cloud")
    compile_plugin("guild", "frontier", "society", "commons", "growth", "voice", "skyvoice")
    subprocess.run([sys.executable, "-B", ROOT / "wardrobe/assemble.py", "--cache", cache], check=True)
    jars["wardrobe"] = ROOT / "wardrobe/build/qideng-wardrobe.jar"

    if set(jars) != set(MODULES):
        raise ValueError("incomplete plugin set")
    return jars


def assemble(cache):
    compile_plugins(cache)
    subprocess.run([sys.executable, "-B", ROOT / "society/pack.py"], check=True)
    if (ROOT/"society/build/qideng-folk-26.3.zip").read_bytes() != (HERE/"qideng-folk-26.3.zip").read_bytes():
        raise ValueError("publish and pin the reviewed optional artwork before bundling")
    subprocess.run([sys.executable, "-B", HERE / "bundle.py"], check=True)


def main(cache):
    jars = compile_plugins(cache)
    with ZipFile(HERE / NAME) as candidate:
        for module, file in sorted(jars.items()):
            if file.read_bytes() != candidate.read("plugins/" + file.name):
                raise ValueError(f"{module} differs from the checked-in plugin, check the checkout and JDK build")
    print("PASS all 14 clean plugin builds match the qd31 candidate jars", flush=True)
    subprocess.run([sys.executable, "-B", ROOT / "society/pack.py"], check=True)
    subprocess.run([sys.executable, "-B", HERE / "bundle.py"], check=True)
    for file in (ROOT / "society/build/qideng-folk-26.3.zip",
                 *(ROOT / "cloud/build" / name for name in (NAME, GUIDE, "SHA256SUMS"))):
        data = file.read_bytes()
        if data != (HERE / file.name).read_bytes():
            raise ValueError(f"{file.name} differs from the checked-in asset, check the build platform")
        print("PASS", file.name, sha256(data).hexdigest(), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".lab")
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument("--compile-only", action="store_true", help="compile every plugin without creating or comparing release archives")
    mode.add_argument("--assemble",action="store_true",help="prepare new outputs under build/ only")
    args=parser.parse_args()
    cache=args.cache.resolve()
    if args.compile_only:
        jars=compile_plugins(cache)
        print("PASS compiled",len(jars),"plugins")
    elif args.assemble:
        assemble(cache)
    else:
        main(cache)
