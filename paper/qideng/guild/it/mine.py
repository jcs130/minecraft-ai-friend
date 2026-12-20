"""Disposable host-only Mineflayer compatibility test, never connects to a supplied server."""
import json,os,subprocess,shutil,threading,queue,sys,time,hashlib
from pathlib import Path
from keepsake_it import fixture,loaded,t,yard,bind

VIA={
    "ViaVersion-5.13.0.jar":"f496d2323d89f16f00fd68cb2935ef7eb6971fd421b38155512bf5b02c7990dc",
    "ViaBackwards-5.13.0.jar":"e4917afcbce7035c4fa8ae1e719ad1230f1827325f9fe2adc4aae1404092dc35",
}

def via(lab):
    for name,sha in VIA.items():
        f=Path(os.environ["QIDENG_TEST_VIA"])/name
        assert hashlib.sha256(f.read_bytes()).hexdigest()==sha
        shutil.copy2(f,lab.home/"plugins"/name)
    folder=lab.home/"plugins/ViaVersion"
    if not folder.exists():folder.mkdir()
    (folder/"config.yml").write_text("check-for-updates: false\nblock-versions: ['<26.1', '26.2', '>26.3']\n","ascii")

def run(lab,version,scene="wall"):
    a=lab._access_accounts
    assert a.port==lab.port and lab.home.name.startswith("qd-")
    a.passwords["QdCity"]=a.generate()
    a.passwords["QdOther"]=a.generate()
    result=queue.Queue()
    root=Path(os.environ["QIDENG_TEST_MF"]).resolve(strict=True)
    p=subprocess.Popen(["node",str(Path(__file__).with_name("mine.cjs")),str(root),version,str(a.port),scene],
                       stdout=subprocess.PIPE,stderr=subprocess.STDOUT,stdin=subprocess.PIPE,
                       encoding="utf-8",errors="replace",creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    def pump():
        for s in p.stdout:result.put(s.rstrip().replace(a.passwords["QdCity"],"[lab]").replace(a.passwords["QdOther"],"[lab]"))
        result.put(None)
    threading.Thread(target=pump,daemon=True).start()
    def send(line):
        p.stdin.write(line+"\n")
        p.stdin.flush()
    def until(word):
        at=time.monotonic()+85
        while time.monotonic()<at:
            line=result.get(timeout=max(0.1,at-time.monotonic()))
            if line is None:raise AssertionError("client exited before "+word)
            if line.startswith("MINE "):
                print(line[:450],flush=True)
                if line.startswith("MINE FAIL"):raise AssertionError("Mineflayer failed")
                if line.startswith("MINE "+word):return line[len(word)+5:]
        raise AssertionError(word)
    try:
        send(a.passwords["QdCity"])
        until("ONE")
        send(a.passwords["QdOther"])
        until("READY")
        time.sleep(1.4)
        yard.send(lab,"commonscheck","COMMONS ready=true verified=2 basic=2 unsafe=0")
        yard.send(lab,"weather clear","weather")
        yard.send(lab,"time set 1000","1000 tick")
        if scene=="companion":
            send("COMPANION")
            until("COMPANION_COMPLETE")
            assert p.wait(timeout=10)==0
            yard.send(lab,"list","There are 0 of a max")
            return
        if scene=="garden":
            from homestead import verify_agents
            send("GARDEN")
            until("GARDEN_COMPLETE")
            assert p.wait(timeout=10)==0
            verify_agents(lab)
            return
        if scene in ("studio","site"):
            from studio import test
            test(lab,send,until)
            assert p.wait(timeout=10)==0
            return
        yard.send(lab,"tp QdCity -42.5 75 -15 90 8","Teleported")
        yard.send(lab,"tp QdOther -43.5 75 -13.5 90 8","Teleported")
        send("WALL")
        works=json.loads(until("MAPS "))
        wall=json.loads((lab.home/"plugins/QidengGuild/heritage.installed").read_bytes())["maps"][:4]
        assert works==wall
        cover=until("COVER ")
        until("PASS")
        assert p.wait(timeout=10)==0
        time.sleep(1.6)
        yard.send(lab,"list","There are 0 of a max")
        print("PASS Mineflayer",version,"same 4 maps, private 256x256 owner, no tile or caption leaked. Cover",cover[:16],flush=True)
    finally:
        if p.poll() is None:p.terminate()
        p.wait(timeout=8)
        p.stdin.close()
        p.stdout.close()

def main():
    companion="--companion" in sys.argv
    if companion:sys.argv.remove("--companion")
    studio="--studio" in sys.argv
    if studio:sys.argv.remove("--studio")
    legacy="--via" in sys.argv
    if legacy:sys.argv.remove("--via")
    args=yard.base.options()
    if companion:
        assert not studio
        lab,udp=t.prepare(args)
    else:lab,udp=fixture(args)
    if legacy:via(lab)
    print("MINE LAB",lab.home.name,flush=True)
    try:
        if companion:
            with lab.run():
                run(lab,"26.1" if legacy else "26.3","companion")
            t.clean(lab,("一起去看南山的樱花",))
            return
        if studio:
            from studio import verify,place
            place(lab)
            with lab.run():
                loaded(lab)
                run(lab,"26.1" if legacy else "26.3","studio")
            verify(lab)
            from market import depart
            for entry in ("viewer.installed","heritage.installed"):
                assert (lab.home/"plugins/QidengGuild"/entry).is_file()
            before=[p.read_bytes() for p in sorted((lab.home/"plugins/QidengGuild").glob("*.installed"))]
            with lab.run():
                loaded(lab)
                for player,title in (("QdCity","池水无声"),("QdOther","自己的照片")):
                    p,v=t.enter(lab,name=player,again=True)
                    p.say("我的相册")
                    page=v.page("我的相册")
                    assert title in str(page)
                    if player=="QdOther":assert "池水无声" not in str(page)
                    depart(lab,p,0)
            assert [p.read_bytes() for p in sorted((lab.home/"plugins/QidengGuild").glob("*.installed"))]==before
            verify(lab)
            t.clean(lab)
            return
        with lab.run():
            loaded(lab)
        stamp=json.loads((lab.home/"plugins/QidengGuild/heritage.installed").read_bytes())["identity"]
        bind(lab,stamp)
        with lab.run():
            loaded(lab)
            run(lab,"26.1" if legacy else "26.3")
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
