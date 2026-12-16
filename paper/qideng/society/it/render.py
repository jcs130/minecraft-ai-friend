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
    titles={
        "shot-memory":"渡口的薄荷结", "shot-pensive":"渡口的薄荷结", "shot-surprise":"渡口的薄荷结",
        "shot-laugh":"渡口的薄荷结", "shot-fog":"雾里的第三天", "shot-dawn":"委托簿的茶渍",
        "shot-home":"行旅手册", "shot-go":"只发给 QdOther", "shot-personal":"只发给 QdOther",
        "shot-list":"聊天  ·  木槿", "shot-switch":"聊天  ·  闻潮", "shot-padguide":"任务指引  ·  灯河三镇",
        "shot-history":"写给 木槿", "shot-trip":"同行邀约  ·  风里的薄荷", "shot-route":"任务指引  ·  杉岚宿驿站", "shot-town":"任务指引  ·  杉岚宿驿站",
        "shot-proof":"渡口的薄荷结", "shot-answer":"渡口的薄荷结", "shot-homeport":"渡口的薄荷结",
    }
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
            if name in titles:
                assert any("QDLAB screen "+name+" " in line and titles[name] in line for line in log().splitlines()),name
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
                # Keep the resident-only count meaningful. partner_views.py covers active companions.
                yard.require_count(lab,'@e[tag=qd_private_companion]',1)
                scene('pet-rest',2)
                yard.require_count(lab,'@e[tag=qd_private_companion]',0)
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
                if args.handbook:
                    scene('memory-scene')
                    scene('shot-memory')
                    scene('pensive')
                    scene('shot-pensive')
                    scene('surprise')
                    scene('shot-surprise')
                    scene('again')
                    scene('laugh')
                    scene('shot-laugh')
                    scene('promise')
                    scene('exit')
                    from chapters import visit
                    visit(lab,"r02")
                    scene('witness')
                    scene('shot-proof')
                    scene('deliver')
                    scene('exit')
                    visit(lab,"r01")
                    scene('lead-return')
                    scene('shot-answer')
                    scene('ending')
                    scene('shot-homeport')
                    scene('exit')
                    scene('mountain-scene')
                    scene('shot-fog')
                    scene('exit')
                    scene('guild-scene')
                    scene('shot-dawn')
                    scene('exit')
                if not args.handbook:
                    scene('bio')
                    scene('shot-book')
                    scene('folio-chat')
                    scene('shot-whisper')
                    scene('exit')
                    scene('bio')
                    scene('folio-skill')
                    scene('shot-skill')
                    scene('turn-quest')
                    scene('shot-quest')
                    scene('turn-journal')
                    scene('shot-journal')
                    scene('exit')
                    scene('skybook')
                    scene('shot-island')
                    scene('exit')
                    scene('miabook')
                    scene('shot-guild')
                    scene('folio-quest')
                    scene('shot-islandquest')
                    scene('turn-more')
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
                        scene('exit')
                        scene('letter-book')
                        scene('go-chat')
                        scene('shot-go')
                        scene('ink')
                        scene('keep-ink')
                        scene('inspect-ink')
                        scene('post-ink')
                        q.wait('今晚在渡口碰面吧。')
                        scene('shot-personal')
                        scene('exit')
                        scene('handbook')
                        scene('go-guide')
                        scene('shot-guide')
                        scene('task-map')
                        scene('shot-route')
                        scene('exit')
                        scene('road-list')
                        scene('mountain-town')
                        scene('shot-town')
                        scene('exit')
                        scene('friends')
                        scene('resident-tab')
                        scene('shot-list')
                        scene('exit')
                        scene('write-mujin')
                        scene('avatar-wenchao')
                        scene('shot-switch')
                        scene('exit')
                        scene('handbook')
                        scene('pad')
                        scene('shot-pad')
                        scene('pad-guide')
                        scene('shot-padguide')
                        scene('exit')
                        scene('write-mujin')
                        scene('pad-add')
                        scene('shot-added')
                        scene('pad-quick')
                        scene('pad-news',2)
                        scene('shot-history')
                        scene('pad-quick')
                        scene('pad-task')
                        scene('shot-trip')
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
