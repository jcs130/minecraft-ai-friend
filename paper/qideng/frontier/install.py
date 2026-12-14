"""Install a fresh online-mode Paper 26.3 #277 instance. Never starts a server or changes Windows settings."""
import argparse
import os
from pathlib import Path
import shutil
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build import ROOT, build, fetch, prepare
from frontier.world import PACKS
from story import replay as story
from voice import replay as voice

SEED = 2603277
WORLD = "qideng"


def validate(root, cache):
    if root.resolve(strict=True) != root:
        raise ValueError("use the physical instance directory, not a link")
    for path in (root / "qideng.instance", root / "jdk/bin/java.exe", root / "jdk/bin/javac.exe"):
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f"missing or linked instance file: {path.name}")
    if (root / "qideng.instance").read_text("utf-8-sig").strip() != "qideng-paper-26.3":
        raise ValueError("wrong instance marker")
    for target in (root / "server", root / "ops"):
        if os.path.lexists(target) or cache.is_relative_to(target):
            raise FileExistsError(f"requires a fresh destination, separate from cache: {target}")


def configure(server):
    enabled = ",".join("file/" + name for name, _, _ in PACKS)
    (server / "server.properties").write_text(f"""server-ip=
server-port=25633
online-mode=true
enforce-secure-profile=true
white-list=false
enforce-whitelist=false
management-server-enabled=false
enable-rcon=false
enable-jmx-monitoring=false
enable-query=false
enable-command-block=false
pause-when-empty-seconds=-1
difficulty=normal
gamemode=survival
view-distance=7
simulation-distance=5
max-players=16
spawn-protection=0
level-name={WORLD}
level-type=minecraft:normal
level-seed={SEED}
generate-structures=true
initial-enabled-packs=vanilla,{enabled}
motd=\\u6816\\u706f\\u4e91\\u57ce
""", "ascii")
    (server / "eula.txt").write_text("eula=true\n", "ascii")
    for name, content in {
        "QidengFrontier/config.yml": f"enabled: true\nworld: {WORLD}\nseed: {SEED}\ncreeper-repair-seconds: 600\n",
        "QidengResidents/config.yml": "frontier-shops: true\n",
        "voicechat/voicechat-server.properties": "bind_address=\nvoice_host=\nport=24633\n"
                                                "force_voice_chat=false\nallow_recording=false\n",
    }.items():
        path = server / "plugins" / name
        path.parent.mkdir()
        path.write_text(content, "ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--cache", required=True, type=Path)
    parser.add_argument("--instance", required=True, type=Path)
    parser.add_argument("--accept-eula", action="store_true", required=True,
                        help="I agree to https://aka.ms/MinecraftEULA for this server")
    parser.add_argument("--public", action="store_true", required=True,
                        help="Bind game and voice on all interfaces, online mode, no whitelist")
    args = parser.parse_args()
    root, cache = args.instance.absolute(), args.cache.resolve()
    validate(root, cache)
    os.environ["JAVA_HOME"] = str(root / "jdk")
    for name in ("JDK_JAVA_OPTIONS", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS"):
        os.environ.pop(name, None)

    paper, vanilla = prepare(cache)
    svc = fetch(cache / voice.SVC_NAME, voice.SVC_URL, voice.SVC_SHA)
    beton = story.download(cache)
    residents = build("residents", cache)
    jars = [build("core", cache), residents, build("growth", cache), build("frontier", cache),
            build("voice", cache, [residents, svc]), svc, beton]
    packs = [fetch(cache / name, "https://cdn.modrinth.com/data/" + path, digest)
             for name, path, digest in PACKS]

    # Keep incomplete downloads, failed builds and configuration errors out of server/ and ops/.
    with tempfile.TemporaryDirectory(dir=root, prefix=".qideng-install-") as tmp:
        stage = Path(tmp)
        server = stage / "server"
        plugins = server / "plugins"
        plugins.mkdir(parents=True)
        (server / "cache").mkdir()
        datapacks = server / WORLD / "datapacks"
        datapacks.mkdir(parents=True)
        shutil.copyfile(paper, server / "paper.jar")
        shutil.copyfile(vanilla, server / "cache" / vanilla.name)
        for jar in jars:
            shutil.copyfile(jar, plugins / jar.name)
        for pack in packs:
            shutil.copyfile(pack, datapacks / pack.name)
        story.configure(plugins, beton)
        configure(server)
        ops = stage / "ops"
        ops.mkdir()
        for name in ("Watch.ps1", "Control.ps1", "Instance.ps1", "Login.ps1", "Firewall.ps1", "README.md"):
            shutil.copyfile(ROOT / "frontier/ops" / name, ops / name)
        validate(root, cache)
        server.rename(root / "server")
        ops.rename(root / "ops")
    print("Installed Paper 26.3 #277, 7 plugins and 2 datapacks. Server remains stopped.")


if __name__ == "__main__":
    main()
