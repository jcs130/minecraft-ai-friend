"""Create the public compass entry for the already confirmed, synthetic ag_QATrek role, offline."""
import hashlib
import json
from pathlib import Path
import uuid

game=Path("game")
props=(game/"server.properties").read_text("utf8").splitlines()
for line in ("server-ip=127.0.0.1","server-port=29765","motd=REPAIR-LAB-ISOLATED-29765","enable-rcon=false"):
    assert [s for s in props if s.startswith(line.split("=")[0]+"=")]==[line]
assert game.resolve()==Path.cwd().resolve()/"game"
folder=game/"plugins/QiandengjiMaidBridge"
port=json.loads((folder/"native-body-port.json").read_bytes())
assert port["guideCompanions"] and port["port"]==29768 and port['onePartnerPerPlayer']
actor=str(uuid.UUID(bytes=hashlib.md5(b"OfflinePlayer:ag_QATrek").digest(),version=3))
entries=json.loads((folder/"guide-companions.json").read_bytes())["guides"]
[guide]=[g for g in entries if g["ownerId"]==actor and g["confirmed"] is True]
# Native guides stay private. Enrol just the existing QA body as a public, unified
# actor in this disposable world, like an explicitly hosted resident.
registry=json.loads((folder/"native-registry.json").read_bytes())["maids"]
assert registry[guide["maidId"]]["ownerId"]==actor
binding={"ownerId":actor,"maidId":guide["maidId"],"controller":"unified"}
assert port["bindings"] in ([],[binding])
target=game/"plugins/QiandengVoice/npc-voices.json"
sample={"schema":1,"roles":[{"kind":"maid","id":str(uuid.UUID(guide["maidId"])),"ownerId":actor,
                          "name":"TrailTest","voice":"qa_synthetic","range":12}]}
assert target.resolve().is_relative_to(game.resolve())
if target.exists():
    assert json.loads(target.read_bytes())==sample
else:
    with target.open("x",encoding="utf8") as output:
        json.dump(sample,output)
if not port["bindings"]:
    source=folder/"native-body-port.json"
    assert source.resolve().is_relative_to(game.resolve())
    backup=Path("previous-qa-port.json")
    if not backup.exists():
        with backup.open("xb") as output:
            output.write(source.read_bytes())
    assert json.loads(backup.read_bytes())==port
    port["bindings"]=[binding]
    source.write_text(json.dumps(port),encoding="utf8")
print("PASS synthetic explicit identity matches the original registered body")
