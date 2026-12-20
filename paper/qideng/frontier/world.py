"""Provision a new survival world; no access to an existing world directory."""
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from lab import Lab, build
from build import fetch

PACKS = (
    ("Terralith.zip", "8oi3bsk5/versions/fqnsIp6d/Terralith_v2.6.5%2B26.3.zip",
     "9764f1d11a0bfe99c2cd96cd54f346fe756165d14a6f855b394954c171d603d5"),
    ("DungeonsAndTaverns.zip", "tpehi7ww/versions/oEMI4EMf/Dungeons%20and%20Taverns%20v6.2.0.zip",
     "8c57492b7c2eb1cc28a89680798a7aa7b966352917ac3dac04e23e97c767da8a"),
)


def provision(lab, args, seed=2603277):
    if (lab.home / "lab").exists():
        raise ValueError("fresh server only")
    props = lab.home / "server.properties"
    changed = {"level-type": "minecraft:normal", "difficulty": "normal",
               "level-seed": str(seed), "generate-structures": "true",
               "initial-enabled-packs": "vanilla," + ",".join("file/" + n for n, _, _ in PACKS)}
    properties = dict(line.split("=", 1) for line in props.read_text("ascii").splitlines())
    if properties["level-name"] != "lab" or properties["server-ip"] != "127.0.0.1":
        raise ValueError("only an isolated loopback lab may be provisioned")
    properties.pop("generator-settings", None)
    properties.update(changed)
    props.write_text("".join(f"{k}={v}\n" for k, v in properties.items()), "ascii")
    dp = lab.home / "lab/datapacks"
    dp.mkdir(parents=True)
    for name, path, digest in PACKS:
        shutil.copy(fetch(args.cache / name, "https://cdn.modrinth.com/data/" + path, digest), dp / name)
    folder = lab.home / "plugins/QidengFrontier"
    folder.mkdir()
    (folder / "config.yml").write_text(f"enabled: true\nworld: lab\nseed: {seed}\n", "ascii")
    shutil.copy(build("frontier", args.cache), lab.home / "plugins")
    return lab


def new_world(args):
    return provision(Lab(args), args)
