"""Pin the ordinary-player plugins. Only create fresh plugin directories."""
import sys
from pathlib import Path
import shutil

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build import fetch, build

ARTIFACTS = [
    ("Vebnzrzj/versions/kDV5uNjT/LuckPerms-Bukkit-5.5.95.jar",
     "f559bad1effa0eaa00f44191d13512dcce962f271186043ed7ee1c10f39f36cf"),
    ("J6U9o3JG/versions/RLBXWcoP/HuskHomes-Paper-4.11.2.jar",
     "61528149601e622b626e7e2b1b09b466df9450972617a53e37a003fc3814b7ca"),
    ("GOHbQGyX/versions/qANr4L2u/GSit-3.9.0.jar",
     "6e27c8624c822fcb438757f6f7081161b650d823d4f227979287a9c1d2b16799"),
]

CONFIG = {
    "LuckPerms": """auto-install-translations: false
commands-allow-op: false
""",
    "HuskHomes": """language: zh-cn
check_for_updates: false
general:
  max_homes: 3
  max_public_homes: 0
  stack_permission_limits: false
  strict_tpa_requests: true
  strict_tpa_here_requests: true
  teleport_warmup_time: 3
  teleport_warmup_cancel_on_move: true
  teleport_warmup_cancel_on_damage: true
  teleport_request_expiry_time: 60
  names:
    overwrite_existing: false
cross_server:
  enabled: false
luckperms:
  enabled: true
plan:
  enabled: false
map_hook:
  enabled: false
disabled_commands: ['/spawn', '/setspawn', '/warp', '/warplist', '/setwarp', '/editwarp', '/delwarp', '/rtp', '/back', '/tp', '/tphere', '/tpaall', '/tpoffline', '/tpo', '/phome', '/phomelist']
""",
    "GSit": """Lang:
  lang: zh_cn
Options:
  check-for-update: false
  PlayerSit:
    allow-sit: false
    allow-sit-npc: false
""",
}


def artifacts(cache):
    jars = [fetch(cache / path.split("/")[-1], "https://cdn.modrinth.com/data/" + path, digest)
            for path, digest in ARTIFACTS]
    return [*jars, build("commons", cache, [jars[0]])]


def provision(home, jars):
    folder = home / "plugins"
    if any((folder / name).exists() for name in [*CONFIG, "QidengCommons", *(j.name for j in jars)]):
        raise FileExistsError("Already provisioned. Preserve existing plugin data.")
    for name, text in CONFIG.items():
        path = folder / name
        path.mkdir()
        (path / "config.yml").write_text(text, "ascii")
    for jar in jars:
        shutil.copy(jar, folder)
