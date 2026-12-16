"""Disposable host-only Mineflayer compatibility test, never connects to a supplied server."""
import json,os,subprocess,shutil,threading,queue,sys,time,hashlib
from pathlib import Path
from keepsake_it import fixture,loaded,t,yard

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
    folder.mkdir()
    (folder/"config.yml").write_text("check-for-updates: false\nblock-versions: ['<26.1', '26.2', '>26.3']\n","ascii")

def run(lab,version):
    a=lab._access_accounts
    assert a.port==lab.port and lab.home.name.startswith("qd-")
    a.passwords["QdCity"]=a.generate()
    result=queue.Queue()
    root=Path(os.environ["QIDENG_TEST_MF"]).resolve(strict=True)
    p=subprocess.Popen(["node",str(Path(__file__).with_name("mine.cjs")),str(root),version,str(a.port)],
                       stdout=subprocess.PIPE,stderr=subprocess.STDOUT,stdin=subprocess.PIPE,
                       encoding="utf-8",errors="replace",creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    def pump():
        for s in p.stdout:result.put(s.rstrip().replace(a.passwords["QdCity"],"[lab]"))
        result.put(None)
    threading.Thread(target=pump,daemon=True).start()
    def send(line):
        p.stdin.write(line+"\n")
        p.stdin.flush()
    def until(word):
        at=time.monotonic()+55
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
        until("READY")
        time.sleep(1.4)
        yard.send(lab,"commonscheck","COMMONS ready=true verified=1 basic=1 unsafe=0")
        yard.send(lab,"weather clear","weather")
        yard.send(lab,"time set 1000","1000 tick")
        yard.send(lab,"tp QdCity -42.5 75 -15 90 8","Teleported")
        send("WALL")
        assert until("RGBA ")=="71aa0b98f5ac3fbd12f42f04db872ff7a066e3bfd8a3a42f005baec7612fe948"
        works=json.loads(until("MAPS "))
        wall=json.loads((lab.home/"plugins/QidengGuild/heritage.installed").read_bytes())["maps"][:4]
        tiles=[works[str(i)] for i in wall]
        assert len(set(tiles))==4
        until("PASS")
        assert p.wait(timeout=10)==0
        time.sleep(1.6)
        yard.send(lab,"list","There are 0 of a max")
        print("PASS Mineflayer",version,"native dialog, private bounds and complete 256x256",*(k[:12] for k in tiles),flush=True)
    finally:
        if p.poll() is None:p.terminate()
        p.wait(timeout=8)
        p.stdin.close()
        p.stdout.close()

def main():
    legacy="--via" in sys.argv
    if legacy:sys.argv.remove("--via")
    args=yard.base.options()
    lab,udp=fixture(args)
    if legacy:via(lab)
    print("MINE LAB",lab.home.name,flush=True)
    try:
        with lab.run():
            loaded(lab)
            run(lab,"26.1" if legacy else "26.3")
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":main()
