"""Reproduce the qd20 plant veto, then upgrade only the guild jar in a stopped, synthetic world."""
import hashlib
import os
from pathlib import Path
import tempfile
import time
import zipfile

from harbor_stages import fixture,loaded,plant,tools,verify,yard,World
from tide import expect,phase

OLD="2b476487ea4ed2967f2fa550e52f28583d5e7bbff170cea68e6c5c0843e23a8c"
NAME="qideng-guild.jar"

def receipts(folder):
    return {p.name:p.read_bytes() for p in folder.glob("*.installed")}

def exercise(lab,args):
    assert lab.home.name.startswith("qd-") and lab.home.parent.resolve()==args.cache.resolve()
    assert {"level-name=lab","server-ip=127.0.0.1","white-list=true"} <= set(
        (lab.home/"server.properties").read_text("utf8").splitlines())
    plugins=lab.home/"plugins"
    folder=plugins/"QidengGuild"
    file=plugins/NAME
    assert file.parent.resolve()==plugins and file.resolve()==file and not receipts(folder)
    current=file.read_bytes()
    archive=Path(__file__).resolve().parents[2]/"cloud/release/qideng-paper-26.3-qd20.zip"
    assert hashlib.sha256(archive.read_bytes()).hexdigest()==OLD
    with zipfile.ZipFile(archive) as z:
        previous=z.read("plugins/"+NAME)
    assert previous!=current
    file.write_bytes(previous)
    base=lab.home/"lab/dimensions/minecraft/overworld"
    log=lab.home/"logs/latest.log"
    print("UPGRADE LAB",lab.home.name,flush=True)
    with tempfile.TemporaryDirectory(prefix="quay-") as tmp:
        java=tools(args.cache,tmp)
        chart=Path(tmp)/"chart.tsv"
        with chart.open("wb") as stream:java("Chart","dump",output=stream)
        with lab.run():
            loaded(lab)
            assert phase(lab)["built"]==0
            plant(lab,-40,120,"kelp[age=25]")
            yard.send(lab,"save-all flush","Saved the game",45)
        assert lab.proc.poll()==0
        original=receipts(folder)
        assert {"tideline.installed","viewer.installed","heritage.installed"}<=set(original)
        assert not list(folder.glob("*.once"))
        (lab.home/"synthetic.quay").write_text("synthetic","ascii")
        java("HarborCases",lab.home,"1")
        with lab.run():
            loaded(lab)
            until=time.monotonic()+30
            while time.monotonic()<until:
                if "TIDELINE held for review" in log.read_text("utf8"):break
                time.sleep(.25)
            issues=[s for s in log.read_text("utf8").splitlines() if "/ERROR]" in s]
            assert len(issues)==1 and "occupied construction cell Pos[x=-40, y=63, z=120]" in issues[0],issues[:1]
            blocked=phase(lab)
            assert blocked["built"]==0 and blocked["building"]==-1 and sum(blocked["stores"].values())==8
        assert lab.proc.poll()==0
        verify(base,chart,0,True)
        assert receipts(folder)==original and file.read_bytes()==previous
        print("PASS qd20 reproduced one specific kelp veto, no phase-one block placed, all eight shares retained",flush=True)
        file.write_bytes(current)
        with lab.run():
            loaded(lab)
            complete=expect(lab,lambda x:x["built"]==1 and x["building"]==-1,60)
            assert not complete["stores"] and complete["red"]==blocked["red"]
            yard.send(lab,"save-all flush","Saved the game",45)
        assert lab.proc.poll()==0 and "/ERROR]" not in log.read_text("utf8")
        verify(base,chart,1,True)
        w=World(base)
        assert w.block(-40,62,120).split("[")[0]=="kelp" and w.block(-40,63,120).split("[")[0]=="sea_lantern"
        assert receipts(folder)==original and not list(folder.glob("*.once"))
        print("PASS installed guild jar alone, retained kelp and all original receipts, completed without new delivery",flush=True)

if __name__=="__main__":
    os.environ["QIDENG_TEST_TIDELINE"]="1"
    args=yard.base.options()
    lab,_=fixture(args)
    try:exercise(lab,args)
    finally:yard.base.assert_clean(lab)
