"""Only temporary lab characters, a new world and the owner's inert photo edition."""
from build_city import prepare as prepare_lab,loaded,t,yard
from market import ask,travel,depart,artificial
from pathlib import Path
import hashlib,json,os,shutil,time
import re,uuid

def prepare(args):
    return prepare_lab(args,coast=True)

def equip(lab):
    folder=lab.home/"plugins/QidengGuild"
    def copy(env,name):
        src=Path(os.environ[env]).resolve(strict=True)
        with (folder/name).open("xb") as output:output.write(src.read_bytes())
        return hashlib.sha256((folder/name).read_bytes()).hexdigest()
    if os.environ.get("QIDENG_TEST_LENS"):copy("QIDENG_TEST_LENS","lens.paths")
    if os.environ.get("QIDENG_TEST_COMPAT")=="1":
        from mine import via
        via(lab)
    if os.environ.get("QIDENG_TEST_TIDELINE")=="1":
        (folder/"tideline.once").write_text("lab new waters","ascii")
    a=copy("QIDENG_TEST_ROOM","room.qhr")
    b=copy("QIDENG_TEST_GARDEN","garden.qgd")
    (folder/"heritage.once").write_text("lab "+a+" "+b,"ascii")

def fixture(args):
    lab,udp=prepare(args)
    equip(lab)
    return lab,udp

def inspect_hall(lab):
    folder=lab.home/"plugins/QidengGuild"
    assert not (folder/"heritage.once").exists()
    record=json.loads((folder/"heritage.installed").read_bytes())
    assert len(set(record["maps"]))==16 and len(set(record["bodies"]))==19
    for block in ("barrel","white_banner","lily_pad","cherry_stairs"):
        pos={"barrel":"-45 75 -17","white_banner":"-39 78 -20","lily_pad":"-36 73 5","cherry_stairs":"-31 79 -17"}[block]
        yard.send(lab,"execute if block "+pos+" minecraft:"+block,"Test passed")
    print("PASS private hall, 19 bodies, 16 fresh tiles and pond",flush=True)
    return record

def bind(lab,stamp):
    assert lab.home.name.startswith("qd-") and lab.proc.poll() is not None
    who=uuid.UUID(bytes=hashlib.md5(b"OfflinePlayer:QdCity").digest(),version=3)
    folder=lab.home/"plugins/QidengGuild"
    shutil.copyfile(os.environ["QIDENG_TEST_PLATES"],folder/"hall.qmh")
    with (folder/"custodian.seal").open("x",encoding="ascii") as f:
        f.write(stamp.split(" ")[0]+" "+str(who))


def main():
    args=yard.base.options()
    lab,udp=fixture(args)
    try:
        for phase in (0,1):
            with lab.run():
                loaded(lab)
                p,v=t.enter(lab,again=phase==1)
                if phase==0:artificial(lab)
                travel(lab,p.name,(-44,75,-14))
                time.sleep(2.2)
                page=ask(v,"阿莉娅","我的相册在哪","雨夜里的公会" if phase else "我的相册")
                if phase:assert "睡莲" in str(page) and "萌萌" in str(page)
                else:
                    assert "萌萌" not in str(page) and "睡莲" not in str(page)
                    assert not (lab.home/"plugins/QidengGuild/hall.qmh").exists()
                from correspondence import press
                press(v,page,"看旧物")
                view=v.page("西墙旧物")
                if phase==0:
                    assert "查看原位清单" not in str(view)
                else:
                    assert str(view).count("查看原位清单")==3
                    press(v,view,"木桶 2")
                    listing=v.page("旧公会藏品")
                    press(v,listing,"下一页")
                    listing=v.page("旧公会藏品")
                    press(v,listing,"翻阅藏书")
                    for n in range(1,6):
                        folio=v.page("萌萌的藏书")
                        assert (str(n)+" / 5") in str(folio["title"])
                        if n<5:press(v,folio,"下一页")
                    print("PASS lab binding, authorized only, paged collection and five archival leaves",flush=True)
                assert "海渊之矛" in str(view) and "夜空之弦" in str(view)
                print("PASS exhibit attribution and sealed cabinets",flush=True)
                travel(lab,p.name,(-42,74,6))
                time.sleep(2.2)
                if phase==0:before=inspect_hall(lab)
                else:assert inspect_hall(lab)==before
                depart(lab,p,0)
            if phase==0:
                # Offline grant to this throwaway identity on the second boot of the *same* fixture.
                bind(lab,before["identity"])
        t.clean(lab)
        print("PASS identical frames, maps and receipts after restart",flush=True)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
