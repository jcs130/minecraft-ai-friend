"""Off-screen Fabric integration test. No user profile, live world or external account."""
from pathlib import Path
import sys,time,re,argparse
sys.path.insert(0,str(Path(__file__).resolve().parent))
import render_lab as g
import village as t
from village import yard
def output(*a):print(*a,flush=True)
def trial():
    parse=argparse.ArgumentParser()
    parse.add_argument('--client-home',type=Path,required=True)
    parse.add_argument('--modern-ysm',type=Path)
    parse.add_argument('--vulkan',action='store_true')
    parse.add_argument('--handbook',action='store_true',help='exercise the route HUD and a second synthetic contact')
    parse.add_argument('--local-folio',action='store_true',help='preload unpublished artwork only in this temporary client')
    parse.add_argument('--cache',type=Path,required=True)
    parse.add_argument('--accept-eula',required=True,action='store_true')
    args=parse.parse_args()
    args.cache=args.cache.resolve()
    tmp=g.prep(args.client_home,args.cache,args.modern_ysm,args.vulkan)
    if args.local_folio:
        import shutil
        (tmp/'resourcepacks').mkdir(exist_ok=True)
        shutil.copyfile(Path(__file__).resolve().parents[1]/'build/qideng-folk-26.3.zip',tmp/'resourcepacks/folio.zip')
        with (tmp/'options.txt').open('a',encoding='utf8') as cfg:
            cfg.write('resourcePacks:["vanilla","file/folio.zip"]\n')
    output('GPU',tmp.name)
    lab,udp=t.prepare(args)
    def log():return (tmp/'client-lab.log').read_text('utf-8',errors='replace')
    def wait(match,delay=14):
        limit=time.monotonic()+delay
        while time.monotonic()<limit:
            if re.search('QDLAB '+match,log()):return
            if p.poll() is not None:raise RuntimeError(('closed',p.returncode))
            time.sleep(.25)
        raise TimeoutError(match)
    def scene(name,delay=1.4):
        path=tmp/'scene.lab'
        assert not path.exists()
        matches=len(re.findall('QDLAB accepted '+re.escape(name)+r'\b',log()))
        f=tmp/'scene.tmp';f.write_text(name,'ascii');f.rename(path)
        stop=time.monotonic()+12
        while len(re.findall('QDLAB accepted '+re.escape(name)+r'\b',log()))<=matches:
            if p.poll() is not None: raise RuntimeError(('closed',p.returncode,name))
            if time.monotonic()>stop: raise TimeoutError(name)
            time.sleep(.1)
        if name.startswith('shot-'):
            wait('recorded '+name)
            assert (tmp/'screenshots'/(name+'.png')).is_file()
            output(re.search('QDLAB '+name+' actors=.*',log()).group(0))
        time.sleep(delay)
    def stage():
        r=t.stats(lab,'r01')
        output('r01',[(k,r.get(k)) for k in ['eid','x','y','z','packs','redressed']])
        assert r.get('actor')=='r01'
        lab.send('time set 2000')
        lab.send('tp @e[tag=qd_resident_r01,limit=1] 4.5 71 6.5 0 0')
        lab.send('tp QdCity 4.5 71 12.0 180 10')
        lab.wait('Teleported QdCity',10)
        time.sleep(3.0)
        t.until(lab,lambda state:state.get('z')==8 and state.get('eid')==r['eid'],
                'same resident at quay',24,'r01')
        return r
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            lab.send("weather clear")
            lab.send("time set 2000")
            p=g.start(tmp,args.client_home,lab.port)
            try:
                wait('joined',105)
                time.sleep(3.5)
                yard.send(lab,'commonscheck','COMMONS ready=true verified=1 basic=1 unsafe=0')
                lab.send('tp QdCity 3.5 71 6.5')
                lab.wait('Teleported QdCity')
                time.sleep(4)
                stage()
                scene('off',4)
                scene('shot-base',4)
                scene('bio')
                scene('shot-plain')
                scene('exit')
                assert t.stats(lab)['packs']==0
                scene('on',1)
                def loaded(state):
                    if p.poll() is not None:
                        raise RuntimeError('client closed during pack reload')
                    return state['packs']==1
                t.until(lab,loaded,'real client accepted pack',42)
                stage()
                scene('shot-folk')
                assert 'QDLAB shot-folk actors=9 custom=9' in log()
                scene('bio')
                scene('shot-book')
                scene('folio-chat')
                scene('shot-whisper')
                scene('exit')
                scene('bio')
                scene('folio-skill')
                scene('shot-skill')
                scene('folio-quest')
                scene('shot-quest')
                scene('folio-quest')
                scene('shot-journal')
                scene('exit')
                scene('skybook')
                scene('shot-island')
                scene('exit')
                scene('miabook')
                scene('shot-guild')
                scene('folio-quest')
                scene('shot-islandquest')
                scene('folio-more')
                scene('shot-more')
                scene('exit')
                if args.handbook:
                    q,other=t.enter(lab,"QdOther",2)
                    try:
                        q.command('menu friends')
                        other.choose(other.page('好友簿'),'QdCity')
                        other.choose(other.page('QdCity'),'加为好友')
                        q.wait('已向 QdCity 发出好友邀请')
                        scene('handbook')
                        scene('shot-home')
                        scene('folio-chat')
                        scene('shot-guide')
                        scene('choose-route')
                        scene('shot-route')
                        scene('folio-chat',3)
                        scene('shot-compass')
                        scene('return-book')
                        scene('folio-skill')
                        scene('shot-friends')
                        scene('choose-friend')
                        scene('shot-contact')
                        scene('write-letter')
                        scene('shot-letter')
                        scene('exit')
                        scene('letter-book')
                        scene('folio-quest')
                        scene('shot-channel')
                        scene('folio-chat')
                        scene('shot-local')
                        scene('exit')
                    finally:
                        q.close()
                        lab.wait("QdOther left the game",20)
                        lab.peers.remove(q)
                        yard.send(lab,'save-all flush','Saved the game',40)
                scene('clear',4)
                assert t.stats(lab)['packs']==0
                stage()
                scene('shot-reset')
                assert 'QDLAB hidden MultiButtonDialogScreen world=true' in log()
                assert ('No server-side mod detected, entering client-only mode.' in log())==bool(args.modern_ysm)
                assert 'QDLAB shot-base actors=9 custom=0' in log() and 'QDLAB shot-reset actors=9 custom=0' in log()
            finally:
                code=g.stop(p,tmp)
                output('client',code,[l[l.index("QDLAB"):] for l in log().splitlines() if 'QDLAB' in l][-10:])
            assert code==0
            if args.vulkan:
                assert 'using graphics backend vulkan' in log().lower()
            yard.send(lab,'list','There are 0 of a max',20)
            yard.send(lab,'save-all flush','Saved the game',40)
        t.clean(lab)
        output('PASS',tmp.name,lab.home.name)
    finally:
        yard.base.assert_clean(lab)
if __name__=='__main__':trial()
