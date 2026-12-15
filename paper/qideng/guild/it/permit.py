"""Exercise the real Paper UUID path on a disposable, freshly generated world. No copied data."""
from pathlib import Path
from build_city import prepare,loaded,yard
import hashlib
import os
import sys
import uuid
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"port"))
from identity import identity


def main():
    if os.environ.get("QIDENG_TEST_BASE"):
        raise ValueError("unset QIDENG_TEST_BASE for permit tests")
    conflict="--block" in sys.argv
    if conflict:sys.argv.remove("--block")
    lab,_=prepare(yard.base.options())
    folder=lab.home/"plugins/QidengGuild"
    token=folder/"install.once"
    digest=hashlib.sha256((folder/"districts.qba").read_bytes()).hexdigest()
    marker=folder/"districts.installed"
    ow=lab.home/"lab/dimensions/minecraft/overworld"
    expected="missing installation approval"
    def deny(label,reason):
        with lab.run():
            yard.send(lab,"qdguild","GUILD ready=false installing=false",60)
            if label=="world" and conflict:
                yard.send(lab,"forceload add -28 -14","Marked chunk",30)
                yard.send(lab,"setblock -28 75 -14 minecraft:barrel","Changed the block",30)
                yard.send(lab,"item replace block -28 75 -14 container.0 with minecraft:bread 3","Replaced|Set|bread|Bread",20)
        log=(lab.home/"logs/latest.log").read_text("utf8")
        assert not marker.exists() and token.is_file() and not (folder/"guild.sqlite").exists()
        assert reason in log and "GUILD ready=true" not in log and "ATLAS installed=" not in log
        assert all("GUILD inactive" in s for s in log.splitlines() if "/ERROR]" in s)
        print("PASS refused",label,flush=True)
    try:
        token.write_text(str(uuid.uuid4())+" "+digest,"ascii")
        deny("world",expected)
        uid=identity(ow)
        token.write_text(uid+" "+"0"*64,"ascii")
        deny("digest",expected)
        token.write_text(uid+" "+digest,"ascii")
        if conflict:
            with lab.run():
                lab.wait("pre-existing container",180)
                yard.send(lab,"qdguild","GUILD ready=false installing=false",30)
                line=yard.send(lab,"data get block -28 75 -14 Items","has the following",30)
                assert "minecraft:bread" in line and "3" in line
            assert token.is_file() and not marker.exists() and not (folder/"guild.sqlite").exists()
            print("PASS existing barrel and 3 bread preserved",flush=True)
            return
        for i in range(2):
            with lab.run():
                loaded(lab)
                yard.send(lab,"qdguild","GUILD ready=true installing=false")
                assert marker.read_text("ascii").strip()==uid+" "+digest and not token.exists()
            log=(lab.home/"logs/latest.log").read_text("utf8")
            assert ("/ERROR]" not in log) and log.count("ATLAS installed=282")==1-i
            print("PASS strict approval",i,flush=True)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
