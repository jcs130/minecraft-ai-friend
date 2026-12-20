"""Isolated Windows lab. Use the release's pinned files, not the launcher's live profile."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import shutil
import sys
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "society/it"), str(ROOT / "portal/client")]
import pack
import pad
from pad import g, t


def satchel(scene, log):
    """Fresh companion, no equipment. Verify empty UI slots on the actual client."""
    scene("joy-right", .85)
    scene("shot-bagfocus", 1.3)
    assert any("selected shot-bagfocus " in line and "行囊与装备" in line for line in log().splitlines())
    scene("joy-a", 1.6)

    def sample(task="satchel-read"):
        scene(task, .12)
        line = next(line for line in reversed(log().splitlines()) if "QDLAB satchel " in line)
        result = re.search(r"QDLAB satchel (\S+) hover=(-?\d+) items=(\d+) cursorEmpty=(\w+) window=(\d+) state=(\d+)", line)
        assert result and result[1] == task and result.group(3, 4) == ("0", "true"), line
        return int(result[2])

    def shot(tag):
        scene("shot-bag"+tag, 1.2)
        assert "QDLAB recorded shot-bag"+tag in log(), tag

    shot("before")
    for slot, name in ((46, "equip"), (36, "head")):
        current = sample()
        seen = set()
        for _ in range(16):
            if current == slot or current in seen:
                break
            seen.add(current)
            if current < 0:
                direction = "down"
            elif current // 9 != slot // 9:
                direction = "down" if current < slot else "up"
            else:
                direction = "right" if current < slot else "left"
            scene("joy-"+direction, .38)
            current = sample()
        if current == slot:
            scene("joy-a", .8)
            method = "Controlify D-pad + A"
        else:
            sample("satchel-inject-"+name)
            method = "client game-mode injection (no controller hover)"
        shot(name)
        sample()
        print("PASS satchel", slot, method, "36..53 and cursor empty", flush=True)
    scene("close")


def run(args):
    if not __debug__:
        raise RuntimeError("enable Python assertions")
    args.cache = args.cache.resolve(strict=True)
    args.mods = args.mods.resolve(strict=True)
    assert pack.PUBLIC.read_bytes() == pack.build()
    with zipfile.ZipFile(pack.PUBLIC) as z:
        index = json.loads(z.read("modrinth.index.json"))
        address = z.read("overrides/servers.dat")
    assert index["dependencies"] == {"minecraft": "26.3", "fabric-loader": "0.20.1"}
    assert len(index["files"]) == 5 and address == pack.servers()
    expected = {}
    for row in index["files"]:
        path = Path(row["path"])
        assert path.parent.as_posix() == "mods" and path.suffix == ".jar"
        src = args.mods / path.name
        data = src.read_bytes()
        assert len(data) == row["fileSize"]
        assert row["hashes"] == {alg:hashlib.new(alg, data).hexdigest() for alg in ("sha1", "sha512")}
        with zipfile.ZipFile(src) as jar:
            ident = json.loads(jar.read("fabric.mod.json"))["id"]
            assert ident not in expected
            expected[ident] = src
    assert set(expected) == {"fabric-api", "controlify", "yet_another_config_lib_v3", "yes_steve_model", "voicechat"}
    if not args.plain:
        expected["qideng_closet"] = pack.HELPER
    args.modern_ysm = expected["yes_steve_model"]
    original_start = g.start

    def start(tmp, home, port):
        # Keep all lab data isolated from the real client profile.
        if not args.plain:
            with zipfile.ZipFile(pack.PUBLIC) as z:
                for entry in (pack.MODEL_PATH, pack.CREDIT_PATH):
                    dest=tmp/entry.removeprefix("overrides/")
                    dest.parent.mkdir(exist_ok=True,parents=True)
                    dest.write_bytes(z.read(entry))
        path = tmp / "mods"
        old = path / "fabric-api-0.165.0+26.3.jar"
        if old.name != expected["fabric-api"].name:
            old.rename(tmp / old.name)
        for src in expected.values():
            shutil.copyfile(src, path / src.name)
        assert {f.name for f in path.iterdir()} == {"qdlab.jar"} | {f.name for f in expected.values()}
        (tmp / "servers.dat").write_bytes(address)
        (tmp / "accept-theme.lab").touch()
        # Never use an operator microphone, credentials, or the public endpoint for testing.
        cfg = tmp / "config/voicechat/voicechat-client.properties"
        cfg.parent.mkdir(exist_ok=True)
        cfg.write_text("disabled=true\nmuted=true\nonboarding_finished=true\n", "ascii")
        print("PASS isolated installation", len(expected), flush=True)
        return original_start(tmp, home, port)

    def test(lab, tmp, scene, log):
        text = log()
        for ident in expected:
            assert any(line.lstrip().startswith("- " + ident + " ") for line in text.splitlines()), ident
        assert "[voicechat] Server acknowledged connection check" in text
        print("PASS SVC connection confirmed",flush=True)
        scene("joy-connect", 8)
        assert "栖灯衣装目录已发送" in log()
        t.yard.send(lab,"ysm","clients=1 versions=1 answers=1 catalogs=1 requests=1 .*active=1 .*uniforms=[1-9]")
        lab.send("weather clear")
        lab.send("time set 1000")
        t._move(lab, "4.5 71 7.5 180 0")
        t._settled(lab, 0, False)
        # Walkers may already have left their first stop. Approach the same loaded body.
        t.yard.send(lab, "execute at @e[tag=qd_resident_r01,limit=1] run tp QdCity ~ ~ ~1.8 180 0",
                    "Teleported QdCity")
        scene("watch", 1.5)
        scene("street", 1.2)
        scene("shot-chat", 1.3)
        assert "QDLAB screen shot-chat 木槿 · 码头药师" in log()
        scene("exit")
        if args.satchel:
            t._move(lab, "8.5 71 11.85 180 8")
            t.yard.send(lab,"tp @e[tag=qd_private_companion,limit=1] 8.5 71 9.4 0 0","Teleported")
        scene("pet-open", 1.6)
        scene("joy-down", .9)
        scene("joy-down", .9)
        scene("shot-pack", 1.8)
        text = log()
        assert "Sync state: PREPARING" in text
        if not args.plain:
            assert "Local clothing ready 22/22" in text
        assert "Qideng Lab Gamepad" in text
        assert "QDLAB screen shot-pack 我的伙伴" in text
        assert any("selected shot-pack " in line and "工作模式" in line for line in text.splitlines())
        if args.satchel:
            satchel(scene, log)
        else:
            scene("exit")
        scene("leave", 2)
        print(f"PASS Fabric 26.3, {len(expected)} loaded mods, resource pack, native partner UI and D-pad", flush=True)

    def setup(opts):
        lab, udp = t.prepare(opts, wardrobe=True)
        if args.collection:
            shutil.copytree(args.collection, lab.home / "plugins/QidengWardrobe/companions")
        cfg = lab.home / "plugins/QidengSociety/config.yml"
        cfg.write_text(cfg.read_text("ascii").replace("offer-art-on-login: false", "offer-art-on-login: true"), "ascii")
        (lab.home / "plugins/QidengVoice/config.yml").unlink()
        return lab, udp

    with patch.object(g, "start", start):
        pad.run(args, args.client_home, test, setup=setup)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for opt in ("--client-home", "--cache", "--mods"):
        p.add_argument(opt, type=Path, required=True)
    p.add_argument("--accept-eula", action="store_true", required=True)
    p.add_argument("--plain", action="store_true", help="Test unmodified ModernYSM without the closet extension")
    p.add_argument("--collection", type=Path, help="Reviewed standalone server-side wardrobe directory")
    p.add_argument("--satchel", action="store_true", help="Check a new companion's inventory using Controlify")
    run(p.parse_args())
