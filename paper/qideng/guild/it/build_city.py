"""Boot only disposable 26.3 servers. Never pass a player world or an old region file."""
import hashlib
import os
from pathlib import Path
import shutil
import sys
import time
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"society/it"))
import village as t
from village import yard


def _prepare_coast(lab,cache):
    """Only in the new loopback lab. The real installer requires already generated coastal chunks."""
    settings=(lab.home/"server.properties").read_text("utf8")
    if (lab.home.resolve().parent!=cache.resolve() or not lab.home.name.startswith("qd-")
            or (lab.home/"plugins/qideng-guild.jar").exists()
            or {p.name for p in (lab.home/"lab").iterdir()}!={"datapacks"}
            or {p.name for p in (lab.home/"lab/datapacks").iterdir()}!={"Terralith.zip","DungeonsAndTaverns.zip"}
            or not {"level-name=lab","server-ip=127.0.0.1","white-list=true"}<=set(settings.splitlines())):
        raise ValueError("expected a new lab before guild installation")
    # The block atlas does not cover every tree or every island on the water.
    # Use the actual terrain generator, never fill cells or ignore a failed site check.
    areas=((-59,-34,-24,15),(-81,91,-18,159))
    with lab.run():
        for x,z,xx,zz in areas:
            rectangle=f"{x} {z} {xx} {zz}"
            yard.send(lab,"forceload add "+rectangle,"Marked .*chunk",45)
            try:
                for cx in range(x//16,xx//16+1):
                    for cz in range(z//16,zz//16+1):
                        until=time.monotonic()+90
                        while time.monotonic()<until:
                            result=yard.send(lab,f"execute if loaded {cx*16+8} 73 {cz*16+8}","Test passed|Test failed",30)
                            if "Test passed" in result:break
                            time.sleep(.25)
                        else:raise AssertionError(("unavailable fixture chunk",cx,cz))
            finally:
                yard.send(lab,"forceload remove "+rectangle,"Unmarked .*chunk",35)
        yard.send(lab,"save-all flush","Saved the game",90)
    print("PASS generated and released courtyard and pier chunks on a new loopback world",flush=True)


def prepare(args,*,coast=False):
    atlas=Path(os.environ["QIDENG_TEST_ATLAS"]).resolve(strict=True)
    lab,udp=t.prepare(args)
    if coast and not os.environ.get("QIDENG_TEST_BASE"):_prepare_coast(lab,args.cache)
    plugins=lab.home/"plugins"
    jar=yard.build.build("guild",args.cache,[plugins/("qideng-"+name+".jar") for name in
              ("frontier","society","commons","growth","voice","skyvoice")])
    shutil.copy2(jar,plugins)
    folder=plugins/"QidengGuild"
    folder.mkdir()
    digest=hashlib.sha256(atlas.read_bytes()).hexdigest()
    shutil.copyfile(atlas,folder/"districts.qba")
    (folder/"install.once").write_text("lab "+digest,"ascii")
    if os.environ.get("QIDENG_TEST_BASE"):
        source=Path(os.environ["QIDENG_TEST_BASE"]).resolve(strict=True)
        if source.parent!=args.cache or not source.name.startswith("qd-"):
            raise ValueError("expected isolated lab")
        src=source/"lab/dimensions/minecraft/overworld"
        dest=lab.home/"lab/dimensions/minecraft/overworld"
        for group in ("region","poi"):
            if (src/group).is_dir():
                shutil.copytree(src/group,dest/group)
    print("GUILD18 LAB", lab.home.name,digest,flush=True)
    return lab,udp


def loaded(lab):
    lab.send("qdguild")
    line=lab.wait(r"GUILD (ready=true|ready=false installing=false|inactive)|Error occurred while enabling QidengGuild",760)
    assert "ready=true" in line,line


def main():
    lab,udp=prepare(yard.base.options())
    try:
        for i in range(2):
            with lab.run():
                loaded(lab)
                yard.base.voice.check_udp(lab.proc.pid,udp)
                yard.send(lab,"qdguild","GUILD ready=true installing=false")
                yard.send(lab,"forceload add -28 -14","Marked chunk",30)
                time.sleep(.6)
                if i==0:
                    yard.send(lab,"item replace block -28 75 -14 container.0 with minecraft:bread 3","Replaced|Set|bread|Bread",20)
                line=yard.send(lab,"data get block -28 75 -14 Items","has the following|not a block|not loaded",20)
                assert "minecraft:bread" in line and "3" in line,line
                yard.send(lab,"forceload remove -28 -14","Unmarked|no longer|Removed",20)
                yard.send(lab,"save-all flush","Saved the game",65)
                print("PASS clean city start",i,flush=True)
            marker=lab.home/"plugins/QidengGuild/districts.installed"
            assert marker.exists() and not (marker.parent/"install.once").exists()
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
