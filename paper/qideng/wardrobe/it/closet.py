"""Two real, isolated Fabric players. No live accounts, stored player data or public game endpoint."""
import argparse, hashlib, json, re, secrets, shutil, sys, time, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0]=[str(ROOT/'society/it'),str(ROOT/'portal/client')]
import pack, pad
from pad import g,t

def note(*args):print(*args,flush=True)

class Guest:
    def __init__(self,args,name):
        self.name=name
        self.vanilla=args.legacy_peer and name=="QdOther"
        self.args=args
        controller=next(iter(pad.MODS))
        self.tmp=tmp=g.prep(args.client_home,args.cache,args.mods/'openysm-fabric-26.3-5.jar',
                             controller=g.check(args.mods/controller,pad.MODS[controller]))
        original=tmp/'mods/fabric-api-0.165.0+26.3.jar'
        original.rename(tmp/original.name)
        assert pack.PUBLIC.read_bytes()==pack.build()
        with zipfile.ZipFile(pack.PUBLIC) as z:
            for ent in json.loads(z.read('modrinth.index.json'))['files']:
                file=Path(ent['path'])
                assert file.parent.as_posix()=='mods' and file.suffix=='.jar'
                data=(args.mods/file.name).read_bytes()
                assert len(data)==ent['fileSize'] and hashlib.sha512(data).hexdigest()==ent['hashes']['sha512']
                (tmp/file).write_bytes(data)
            for entry in () if self.vanilla else (pack.HELPER_PATH,pack.MODEL_PATH,pack.CREDIT_PATH):
                dest=tmp/entry.removeprefix('overrides/')
                dest.parent.mkdir(parents=True,exist_ok=True)
                dest.write_bytes(z.read(entry))
        for p,content in [('voicechat/voicechat-client.properties','disabled=true\nmuted=true\nonboarding_finished=true\n'),
                          ('controlify/controlify.json',json.dumps({"schema_version":17,"global":{"out_of_focus_input":True},"devices":{}}))]:
            f=tmp/'config'/p
            f.parent.mkdir(exist_ok=True,parents=True)
            f.write_text(content,'utf8')
        (tmp/'rejoin.lab').write_text('Qd9'+secrets.token_hex(7)[:13],'ascii')
        if name=="QdCity":(tmp/"stale-preview.lab").touch()
        if args.art:(tmp/'accept-theme.lab').touch()
        self.proc=None
        note('prepared',name,tmp.name)
    def log(self):
        f=self.tmp/'client-lab.log'
        return f.read_text('utf8',errors='replace') if f.is_file() else ''
    def wait(self,marker,n=1,timeout=16):
        limit=time.monotonic()+timeout
        while time.monotonic()<limit and self.proc.poll() is None:
            if self.log().count(marker)>=n:return
            time.sleep(.16)
        raise AssertionError((self.name,marker,n,self.proc.poll()))
    def start(self,port):
        (self.tmp/'close.lab').unlink(missing_ok=True)
        self.proc=g.start(self.tmp,self.args.client_home,port,self.name)
        self.wait('QDLAB joined',timeout=140)
    def ready(self):
        if self.vanilla:
            self.wait("栖灯衣装目录已发送", timeout=100)
            assert "Local clothing ready" not in self.log()
            note('PASS plain ModernYSM client')
            return
        self.wait('Local clothing ready 22/22',timeout=120)
        self.wait('本机衣橱已就绪')
        note("PASS",self.name,"client built-ins + original local pack acknowledged")
    def stop(self):
        if self.proc is not None:
            code=g.stop(self.proc,self.tmp)
            self.proc=None
            assert code==0,(self.name,code)
    def finish(self):
        try:self.stop()
        finally:(self.tmp/'rejoin.lab').unlink(missing_ok=True)
    def scene(self,name,delay=.45):
        before=self.log()
        marker='QDLAB accepted '+name+'\n'
        f=self.tmp/'scene.tmp'
        f.write_text(name,'ascii')
        f.rename(self.tmp/'scene.lab')
        self.wait(marker,before.count(marker)+1)
        if name.startswith("shot-"):self.wait("QDLAB recorded "+name)
        time.sleep(delay)
        return self.log()[len(before):]
    def check(self,who,model,texture):
        end=time.monotonic()+12
        marker=f'native-{who} model={model} texture={texture} active=true ready=true'
        while time.monotonic()<end:
            if marker in self.scene('native-info',.4):
                note('PASS',self.name,marker)
                return
        raise AssertionError(marker)
    def item(self,text):
        (self.tmp/'test-garment.lab').write_text(text,'utf8')
        self.scene('pet-first',.85)
    def native(self,key,take=False):
        (self.tmp/'test-look.lab').write_text(key,'ascii')
        self.scene('native-open',.6)
        grid=self.scene('native-grid')
        assert 'locked=true' not in grid and 'qideng_jade locked=false' in grid,grid[:380]
        if take:self.scene("shot-grid",1)
        self.scene('native-search',.36)
        observed=self.scene('native-wear',.6)
        note(next(line.split('QDLAB ')[-1] for line in observed.splitlines() if 'QDLAB choice expected=' in line))
        assert 'native-press '+key+' locked=false active=true' in observed
        assert 'pressed expected='+key+' holder='+key+'\n' in observed,key
        if key=='qideng_maple':
            assert 'stale fixture qideng_jade' in observed
            note('PASS stale preview fixture corrected')
        self.scene('exit')
    def rejoin(self,lab):
        self.stop()
        t.yard.send(lab,'list','There are 1 of a max',20)
        (self.tmp/'client-lab.log').rename(self.tmp/'initial.log')
        (self.tmp/'return.lab').touch()
        self.start(lab.port)
        self.ready()

def test(args):
    assert __debug__
    args.cache=args.cache.resolve()
    args.mods=args.mods.resolve()
    lab,udp=t.prepare(args,wardrobe=True)
    if args.art:
        path=lab.home/'plugins/QidengSociety/config.yml'
        path.write_text(path.read_text('ascii').replace('offer-art-on-login: false','offer-art-on-login: true'),'ascii')
    if args.collection:shutil.copytree(args.collection,lab.home/'plugins/QidengWardrobe/companions')
    with zipfile.ZipFile(pack.HELPER) as z:
        client_ids={source:'closet/x'+sha[:15] for sha,source in
                    (x.split('\t') for x in z.read('qideng-client.tsv').decode().splitlines())}
    boy=client_ids['misc/3_default_boy']
    traveler=client_ids['pack']
    guests=[]
    try:
        with lab.run():
            t.yard.base.voice.check_udp(lab.proc.pid,udp)
            try:
                for name in ('QdCity','QdOther'):
                    guest=Guest(args,name);guests.append(guest)
                    guest.start(lab.port)
                a,b=guests
                a.ready();b.ready()
                if args.art:t.until(lab,lambda s:s["packs"]==2,"both have artwork",45)
                count=str(1 if args.legacy_peer else 2)
                t.yard.send(lab,'ysm','clients=2 .*active=2 .*bridges='+count)
                def stand():
                    t.yard.send(lab,'tp QdCity 6.5 71 12.2 180 5','Teleported QdCity')
                    t.yard.send(lab,'tp QdOther 6.5 71 8.5 0 5','Teleported QdOther')
                    time.sleep(2)
                def shared(key,texture):
                    a.check('self',key,texture)
                    if b.vanilla and key.startswith("closet/"):
                        readback=b.scene("native-info")
                        assert "native-other model=default texture=default active=false" in readback
                        assert "closet/x" not in readback
                        note("PASS peer remains on normal skin, no uninstalled IDs")
                    else:b.check('other',key,texture)
                stand()
                a.native('qideng_maple',True)
                shared('qideng_maple','cloth')
                if args.walk_rack:
                    rows=[("qideng_jade","cloth"),("qideng_dusk","cloth")]
                    if args.collection:
                        rows.extend(("qideng_x"+r[0][:15],r[4] if len(r)==6 else "cloth")
                                    for r in (s.split("\t") for s in (args.collection/"manifest.tsv").read_text("utf8").splitlines()))
                    with zipfile.ZipFile(ROOT/"wardrobe/build/qideng-wardrobe.jar") as z:
                        for r in z.read("outfits/client.tsv").decode("utf8").splitlines():
                            parts=r.split("\t")
                            key="closet/x"+parts[0][:15]
                            if key!=boy:rows.append((key,parts[3].split(",")[0]))
                    for i,(key,texture) in enumerate(rows):
                        a.native(key)
                        shared(key,texture)
                        note("PASS selection",i+1,"of",len(rows))
                a.native(boy)
                shared(boy,'blue')
                a.scene('pet-me',.9);a.scene('my-local',.85)
                a.scene('shot-local',.9)
                a.item("蓝红少年")
                a.scene('my-color',.8);a.scene('exit')
                shared(boy,'red')
                a.scene('pet-open',.9);a.scene('pet-tailor',.8);a.scene('pet-sets',.8)
                n=len((args.collection/'manifest.tsv').read_text('utf8').splitlines()) if args.collection else 0
                for i in range((n+21)//8):a.scene('my-next',.85)
                a.item("雪鸢");a.scene("pet-adopt",1.4);a.scene("exit")
                a.check('person',traveler,'xueyuan')
                shared(boy,'red')
                a.rejoin(lab)
                stand()
                shared(boy,'red')
                a.check('person',traveler,'xueyuan')
                a.native(traveler)
                shared(traveler,'xueyuan')
                a.native('default')
                a.wait("已收起栖灯衣装")
                time.sleep(2)
                assert 'native-other model=default ' in b.scene("native-info")
                t.yard.send(lab,'ysm','clients=2 .*rejected=0 timeouts=0 active=2 .*bridges='+count)
                note('PASS native grid, local and server wear, peer, palette, companion role restoration, reconnect and clear')
            finally:
                for guest in reversed(guests):guest.finish()
            t.yard.send(lab,'list','There are 0 of a max',25)
        t.clean(lab)
    finally:t.yard.base.assert_clean(lab)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for flag in ('cache','client-home','mods','collection'):
        p.add_argument('--'+flag,type=Path,required=flag!='collection')
    p.add_argument('--walk-rack',action='store_true',help='Click every wearable via the native model screen')
    p.add_argument('--art',action='store_true',help='Accept the Paper UI resource pack on both lab clients')
    p.add_argument('--legacy-peer',action='store_true',help='Join QdOther without any helper or extra client files')
    p.add_argument('--accept-eula',action='store_true',required=True)
    test(p.parse_args())
