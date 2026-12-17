"""qd21a to qd22 on a disposable Paper fixture. Only synthetic players and laboratory map receipts."""
from companion_garden import *
import os,zipfile
from pathlib import Path
from keepsake_it import fixture,loaded
from homestead import ledger
from contextlib import closing
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from cloud.release.bundle import MODULES,NAME

def run(args):
    assert t.WARDROBE and os.environ.get('QIDENG_TEST_COMPAT')=='1'
    assert os.environ.get('QIDENG_TEST_TIDELINE')=='1'
    source=Path(os.environ["QIDENG_TEST_LENS"])
    game,prior_folk=source.read_text("utf8").splitlines()
    assert hashlib.sha256(Path(prior_folk).read_bytes()).hexdigest()=="c2efd231d1cb64e13287b421d0bd38c0fea89efbdd32b9a32cadf472033692ea","qd21a needs the original qd20 folk pack at its first boot"
    lab,udp=fixture(args)
    assert lab.home.resolve().parent==args.cache.resolve() and lab.home.name.startswith("qd-")
    assert {"server-ip=127.0.0.1","level-name=lab","white-list=true"}<=set(
        (lab.home/'server.properties').read_text('utf8').splitlines())
    print("UPGRADE LAB",lab.home.name,flush=True)
    plugins=lab.home/'plugins'
    assert len(list(plugins.glob('*.jar')))==23
    guild=plugins/'QidengGuild'
    folder=plugins/'QidengAgents'
    def receipts():
        return {p.name:p.read_bytes() for p in guild.glob('*.installed')}
    rel=Path(__file__).resolve().parents[2]/'cloud/release'
    prior=rel/'qideng-paper-26.3-qd21a.zip'
    assert hashlib.sha256(prior.read_bytes()).hexdigest()=='0b35845cd8e44a196cf56359aae064a5a5b42afa8cf0968de693ebcee2d0732b'
    files={}
    with zipfile.ZipFile(prior) as old,zipfile.ZipFile(rel/NAME) as release:
        for key in MODULES:
            path=plugins/f"qideng-{key}.jar"
            arc='plugins/'+path.name
            assert path.resolve()==path and path.read_bytes()==release.read(arc),key
            if old.read(arc)!=path.read_bytes():
                files[path]=path.read_bytes()
                path.write_bytes(old.read(arc))
    assert len(files)==9 and not receipts() and not (folder/'partners.sqlite').exists()
    with lab.run():
        loaded(lab)
        yard.base.voice.check_udp(lab.proc.pid,udp)
        p,v=t.enter(lab)
        p.command("partner on")
        time.sleep(2)
        p.command("partner name 栗子")
        p.wait("伙伴手册已更新。栗子")
        p.command("partner off")
        p.wait("已暂停伙伴随行")
        old=partner(lab,p)
        assert old[1]==0 and old[3]=="栗子"
        follow_world(p)
        press(v,preview(v,"松风木舍"),"确认入住并前往")
        arrived(p)
        time.sleep(1)
        assert row(lab,p)[0]==2
        depart(lab,p,0)
        yard.send(lab,"save-all flush","Saved the game",55)
    assert lab.proc.poll()==0
    before=receipts()
    assert len(before)>=5 and 'tideline.installed' in before
    homes=ledger(lab)
    assert len(homes)==1
    print("PASS legacy pause, alias and claim persisted with",len(before),"guild receipts",flush=True)
    for f,data in files.items():f.write_bytes(data)
    # Keep both inputs under an exact pin. Exercise an upgraded guild with the old lens
    # on the first run, then the qd22 pack at the second restart.
    lens=guild/"lens.paths"
    assert lens.read_bytes()==source.read_bytes()
    for i in range(2):
        if i==1:
            lens.write_text(game+"\n"+str(rel/'qideng-folk-26.3.zip')+"\n","utf8")
        with lab.run():
            loaded(lab)
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p,v=t.enter(lab,again=True)
            follow_world(p)
            time.sleep(2)
            assert partner(lab,p)==old and ledger(lab)==homes
            assert receipts()==before
            assert '栗子' in str(ask(v,'伙伴','我的伙伴'))
            q,w=t.enter(lab,'QdOther',2,again=bool(i))
            time.sleep(2)
            other=partner(lab,q)
            assert other[0]!=old[0] and other[1]==1 and other[3]==''
            if i==0:new=other
            else:assert other==new
            assert "QdOther的伙伴" in str(ask(w,'伙伴','我的伙伴'))
            with closing(sqlite3.connect((folder/'partners.sqlite').as_uri()+'?mode=ro',uri=True)) as db:
                assert db.execute('SELECT count(*) FROM partners').fetchone()[0]==2
                assert db.execute('PRAGMA quick_check').fetchone()[0]=='ok'
            depart(lab,q,1)
            depart(lab,p,0)
            print("PASS nine published plugins, retained old actor, nickname, pause, plot and guild; one new gift",i+1,flush=True)
        assert lab.proc.poll()==0
    t.clean(lab)
    yard.base.assert_clean(lab)

if __name__=="__main__":
    run(yard.base.options())
