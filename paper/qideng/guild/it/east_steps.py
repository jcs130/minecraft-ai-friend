"""Upgrade only a disposable lab from the exact public qd18 JAR. Never an in-place user world."""
from build_city import ROOT,prepare,loaded,yard
import hashlib
import sys
from zipfile import ZipFile


def main():
    block="--block" in sys.argv
    if block:sys.argv.remove("--block")
    args=yard.base.options()
    lab,_=prepare(args)
    assert lab.home.resolve().parent==args.cache and lab.home.name.startswith("qd-")
    folder=lab.home/"plugins/QidengGuild"
    jar=folder.parent/"qideng-guild.jar"
    token=folder/"east-steps.once"
    receipt=folder/"east-steps.installed"
    original=folder/"districts.installed"
    current=jar.read_bytes()
    with ZipFile(ROOT/"cloud/release/qideng-paper-26.3-qd18.zip") as release:
        prior=release.read("plugins/qideng-guild.jar")
    assert hashlib.sha256(prior).hexdigest()=="2784f324663e6ee9074abd0b0d2d03b6a6a82267290b3a045bf19775426d3d4b"
    assert current!=prior
    def inspect(step=False):
        for point in ("-24 -8","-52 -52"):
            yard.send(lab,"forceload add "+point,"Marked chunk",25)
        checks={"-24 71 -8":"stone_brick_stairs" if step else "stone_bricks",
                "-24 72 -8":"air" if step else "stone_brick_stairs",
                "-49 91 -51":"air" if step else "crafting_table",
                "-52 91 -52":"barrel" if block else "crafting_table" if step else "air"}
        for pos,material in checks.items():
            yard.send(lab,f"execute if block {pos} minecraft:{material} run say QD-PASS","QD-PASS",20)
        if block:
            line=yard.send(lab,"data get block -52 91 -52 Items","has the following",20)
            assert "minecraft:bread" in line and "3" in line,line
        for point in ("-24 -8","-52 -52"):
            yard.send(lab,"forceload remove "+point,"Unmarked|no longer|Removed",20)

    try:
        jar.write_bytes(prior)
        with lab.run():
            loaded(lab)
            if block:
                yard.send(lab,"forceload add -52 -52","Marked chunk",25)
                yard.send(lab,"setblock -52 91 -52 minecraft:barrel","Changed the block",20)
                yard.send(lab,"item replace block -52 91 -52 container.0 with minecraft:bread 3","Replaced|Set|bread|Bread",20)
                yard.send(lab,"forceload remove -52 -52","Unmarked|no longer|Removed",20)
            inspect()
        assert original.is_file() and not receipt.exists() and not token.exists()
        stamp=original.read_bytes()
        jar.write_bytes(current)
        print("PASS qd18 original",flush=True)
        with lab.run():
            loaded(lab)
            inspect()
        assert not token.exists() and not receipt.exists()
        print("PASS no approval, no edits",flush=True)
        token.write_bytes(stamp)
        if block:
            with lab.run():
                yard.send(lab,"qdguild","GUILD ready=false installing=false",30)
                inspect()
            log=(lab.home/"logs/latest.log").read_text("utf8")
            assert "unexpected stair at -52 91 -52" in log and "WEST steps=" not in log
            assert not receipt.exists() and token.read_bytes()==stamp and original.read_bytes()==stamp
            print("PASS refused obstruction, old steps + old table + 3 bread preserved",flush=True)
            return
        for i in range(2):
            with lab.run():
                loaded(lab)
                inspect(True)
            log=(lab.home/"logs/latest.log").read_text("utf8")
            assert "ATLAS installed=" not in log and log.count("WEST steps=4 lanes=4 changed=30")==1-i
            assert not token.exists() and receipt.read_bytes()==original.read_bytes()==stamp
            print("PASS scoped upgrade",i,flush=True)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
