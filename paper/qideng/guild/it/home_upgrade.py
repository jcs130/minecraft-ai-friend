"""Exercise the five-file qd20a upgrade and broken-pair refusal in a disposable loopback lab."""
import hashlib
import os
from pathlib import Path
import time
import zipfile
from homestead import fixture, loaded, t, yard, depart, follow_world, preview, press, arrived, ledger, row, barrel, close, expect
from tide import phase

SOURCE="31e3d55cd89a7908476af60fc8dc3d216866ea0a3ce4b26e277be770a65aa68b"
MODULES=("access","commons","frontier","guild","society")

def exercise(lab,args):
    assert lab.home.name.startswith("qd-") and lab.home.parent.resolve()==args.cache.resolve()
    assert {"level-name=lab","server-ip=127.0.0.1","white-list=true"} <= set(
        (lab.home/"server.properties").read_text("utf8").splitlines())
    plugins=lab.home/"plugins"
    record=plugins/"QidengGuild"
    def receipts():return {f.name:f.read_bytes() for f in record.glob("*.installed")}
    plots=lab.home/"lab/dimensions/qideng/homestead"
    marker=plots/"qideng-home.v1"
    db=plugins/"QidengCommons/homesteads.sqlite"
    log=lab.home/"logs/latest.log"
    assert not receipts() and not plots.exists() and not db.exists()
    files={plugins/("qideng-"+m+".jar") for m in MODULES}
    assert all(p.resolve()==p for p in files)
    fresh={f:f.read_bytes() for f in files}
    path=Path(__file__).resolve().parents[2]/"cloud/release/qideng-paper-26.3-qd20a.zip"
    assert hashlib.sha256(path.read_bytes()).hexdigest()==SOURCE
    print("HOME UPGRADE LAB",lab.home.name,flush=True)
    with zipfile.ZipFile(path) as older:
        for f in files:
            data=older.read("plugins/"+f.name)
            assert fresh[f]!=data
            f.write_bytes(data)
    with lab.run():
        loaded(lab)
        p,_=t.enter(lab)
        p.command("sethome oldtown")
        p.wait("成功设置家")
        depart(lab,p,0)
        yard.send(lab,"save-all flush","Saved the game",45)
    assert lab.proc.poll()==0 and not plots.exists() and not db.exists()
    before=receipts()
    old=phase(lab)
    assert before and old["built"]==0
    print("PASS qd20a named warp, quay and original receipts, no garden",flush=True)
    for f,data in fresh.items():f.write_bytes(data)
    with lab.run():
        loaded(lab)
        yard.send(lab,"commonscheck","HOME ready=true plots=0")
        assert not ledger(lab) and before==receipts() and phase(lab)["built"]==old["built"]
        p,v=t.enter(lab,again=True)
        follow_world(p)
        press(v,preview(v,"松风木舍"),"确认入住并前往")
        arrived(p)
        time.sleep(1)
        assert row(lab,p)==(2,129,0)
        barrel(v,72,72)
        expect(lab,p,2|256)
        close(v)
        p.command("home oldtown")
        p.wait("传送完成",20)
        time.sleep(1)
        yard.send(lab,"execute as QdCity at @s if dimension minecraft:overworld","Test passed")
        # The saved position is the actual arrival platform, so it also earns the return lesson.
        assert expect(lab,p,16)==(2,1|2|16|128|256,0)
        depart(lab,p,0)
        yard.send(lab,"save-all flush","Saved the game",45)
    assert lab.proc.poll()==0 and before==receipts() and not list(record.glob("*.once"))
    t.clean(lab)
    print("PASS five-jar upgrade, old named warp after garden, unchanged receipts and quay",flush=True)
    # Simulate a partial restore on this fixture only. Leave the ledger and all region files intact.
    assert marker.resolve()==marker and marker.is_file()
    original=marker.read_bytes()
    title=ledger(lab)
    try:
        marker.write_bytes(b"incomplete lab backup")
        with lab.run():
            loaded(lab)
            yard.send(lab,"commonscheck","HOME ready=false plots=0")
            p,_=t.enter(lab,again=True)
            p.command("家园")
            p.wait("暂时无法登记")
            depart(lab,p,0)
        errors=[s for s in log.read_text("utf8").splitlines() if "/ERROR]" in s]
        assert len(errors)==1 and "HOME unavailable" in errors[0] and "incomplete homestead" in log.read_text("utf8")
        assert lab.proc.poll()==0 and ledger(lab)==title and marker.read_bytes()==b"incomplete lab backup"
    finally:
        if lab.proc.poll()==0:marker.write_bytes(original)
    with lab.run():
        loaded(lab)
        yard.send(lab,"commonscheck","HOME ready=true plots=1")
        assert ledger(lab)==title
        p,v=t.enter(lab,again=True)
        follow_world(p)
        p.command("回家")
        arrived(p)
        assert ledger(lab)==title and row(lab,p)==(2,1|2|16|128|256,0)
        depart(lab,p,0)
    assert lab.proc.poll()==0 and "/ERROR]" not in log.read_text("utf8") and receipts()==before
    print("PASS incomplete world marker refused once; valid pair restored, single original title and stock",flush=True)

if __name__=="__main__":
    os.environ["QIDENG_TEST_TIDELINE"]="1"
    args=yard.base.options()
    lab,_=fixture(args)
    try:exercise(lab,args)
    finally:yard.base.assert_clean(lab)
