"""Two ordinary players. Only the viewer has ModernYSM, using a fresh offscreen test profile."""
from pathlib import Path
import sys,time,re,argparse
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'society/it'))
import render_lab as g
import village as t
from village import yard
def output(*a):print(*a,flush=True)
def trial():
    parse=argparse.ArgumentParser()
    parse.add_argument('--client-home',type=Path,required=True)
    parse.add_argument('--modern-ysm',type=Path,required=True)
    parse.add_argument('--vulkan',action='store_true')
    parse.add_argument('--tour',action='store_true',help='Check all 34 ground models and the separate vanilla resource pack')
    parse.add_argument('--cache',type=Path,required=True)
    parse.add_argument('--accept-eula',required=True,action='store_true')
    args=parse.parse_args()
    args.cache=args.cache.resolve()
    tmp=g.prep(args.client_home,args.cache,args.modern_ysm,args.vulkan)
    output('GPU',tmp.name)
    lab,udp=t.prepare(args,wardrobe=True)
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
        f=tmp/'scene.tmp';f.write_text(name,'ascii');f.rename(path)
        wait('accepted '+name)
        if name.startswith('shot-'):
            wait('recorded '+name)
            assert (tmp/'screenshots'/(name+'.png')).is_file()
            output(re.search('QDLAB '+name+' actors=.*',log()).group(0))
        time.sleep(delay)
    def status():
        x=yard.send(lab,'ysm','WARDROBE ready=true')
        data={k:int(n) for k,n in re.findall(r'(\w+)=(\d+)',x)}
        return data
    def expect(key,n,secs=15):
        limit=time.monotonic()+secs
        while time.monotonic()<limit:
            res=status()
            if res[key]==n:
                output('PASS',key,n,res)
                return
            if p.poll() is not None or res['rejected']:break
            time.sleep(.6)
        raise AssertionError(('expected',key,n,res))
    def tour():
        def check(name,keys):
            scene('shot-peer'+name,.2)
            rows=re.findall('QDLAB shot-peer'+name+r' folk=(\S+) active=true texture=cloth disabled=false model=qideng_(\w+) id=(\d+)',log())
            got={key:int(eid) for _,key,eid in rows}
            assert set(keys)<=got.keys(),(name,got)
            for k in keys:
                assert got[k]==t.stats(lab,k)['eid'],k
            assert 'shot-peer'+name+' listed=2 ' in log()
            output('PASS',name,'client model IDs match server bodies',len(keys))
        for style,x,y,_ in t.TOWNS:
            t._move(lab,f'{x+.5} {y} 18.5 180 5')
            t._settled(lab,x,False)
            time.sleep(2)
            check(('harbor','cedar','stone')[style],[f'r{i+1+4*style:02d}' for i in range(4)]+[f's{style}{i}' for i in range(5)])
        scene('on',1)
        t.until(lab,lambda state:state['packs']==1,'separate resource pack loaded',42)
        time.sleep(4)
        check('combined',['r01','s00'])
        scene('normal')
        scene('shot-peerlayers')
        assert 'shot-peerlayers actors=9 custom=9' in log()
        scene('residents')
        scene('clear',5)
        assert t.stats(lab)['packs']==0
        check('unloaded',['r01','s00'])
        scene('go')
        yard.until(lab,yard.active,25,'on duty')
        time.sleep(2.5)
        check('dock',['flag','sheep','ward','smith','armor','cleric','fletch'])
        output('PASS 34 real model bindings, cosmetics restored across resource pack reload')
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            assert status()['outfits']==49
            lab.send("weather clear")
            lab.send("time set 2000")
            p=g.start(tmp,args.client_home,lab.port)
            try:
                wait('world',110)
                assert status()['versions']==0
                wait('joined')
                time.sleep(3)
                yard.send(lab,'commonscheck','COMMONS ready=true verified=1 basic=1 unsafe=0')
                # Keep the resident-only count meaningful. partner_views.py covers active companions.
                yard.require_count(lab,'@e[tag=qd_private_companion]',1)
                scene('pet-rest',2)
                yard.require_count(lab,'@e[tag=qd_private_companion]',0)
                expect('clients',1,5)
                peer,view=t.enter(lab,'QdOther',2)
                assert status()['versions']==0 and status()['clients']==1
                lab.send('tp QdOther 6.5 71 8.5 0 0')
                lab.send('tp QdCity 6.5 71 12.2 180 10')
                lab.wait('Teleported QdCity')
                time.sleep(2)
                scene('shot-plain')
                scene('receive')
                expect('active',1,22)
                assert status()['models']==49 and status()['rejected']==0
                for i,look in enumerate(('jade','maple','dusk'),1):
                    peer.command('ysm wear '+look)
                    peer.wait('只对开启同步的兼容客户端展示',10)
                    expect('applied',i)
                    time.sleep(2)
                    scene('shot-peer'+look)
                scene('personal')
                expect('applied',4)
                scene('shot-peerboth')
                owner=t._single(lab,'qd_resident_r01')
                view.check_face(owner,'r01',False)
                eid=view.window.entities[owner]
                yard.send(lab,'tp QdOther 9.5 71 9.5','Teleported QdOther')
                yard.send(lab,'tp QdCity 4.5 71 2.5 0 10','Teleported QdCity')
                yard.send(lab,'tp @e[tag=qd_resident_r01,limit=1] 4.5 71 7.5 0 0','Teleported')
                scene('watch',.56)
                scene('shot-peertown')
                assert 'shot-peertown listed=2 ' in log()
                assert re.search('shot-peertown folk=木槿·码头药师 active=true texture=cloth .*model=qideng_r01 id='+str(eid)+r'\b',log())
                assert t.stats(lab,'r01')['eid']==eid
                yard.send(lab,'list','There are 2 of a max')
                scene('normal')
                scene('shot-peerplain')
                assert 'shot-peerplain listed=2 profiles=2' in log()
                scene('residents')
                scene('shot-peeragain')
                assert 'shot-peeragain folk=木槿·码头药师 active=true texture=cloth' in log()
                view.check_face(owner,'r01',False)
                output('PASS same body, native observer, no extra entries in tab or server list')
                seller=t._single(lab,'qd_worker_0_0')
                view.check_face(seller,'s00',False)
                seller_id=view.window.entities[seller]
                yard.send(lab,'execute at @e[tag=qd_worker_0_0,limit=1] run tp QdCity ~ ~ ~0.9 180 8','Teleported QdCity')
                scene('seller',.8)
                scene('shot-peershop',.2)
                scene('trade')
                assert 'trade hit '+str(seller_id) in log()
                wait('hidden MerchantScreen',6)
                scene('shot-peertrade')
                scene('close')
                assert t.stats(lab,'s00')['eid']==seller_id
                output('PASS actual client cursor, same villager and native merchant screen')
                yard.send(lab,'tp QdCity 6.5 71 12.2 180 10','Teleported QdCity')
                # Another dimension, and an ordinary disconnect, both invalidate tracked IDs.
                yard.send(lab,'execute in qideng:sky run tp QdOther 0.5 97 104.5','Teleported QdOther',25)
                time.sleep(1.5)
                scene('shot-peeraway')
                assert 'shot-peeraway peer active=' not in log()
                yard.send(lab,'execute in minecraft:overworld run tp QdOther 6.5 71 8.5 0 0','Teleported QdOther',25)
                expect('applied',5)
                scene('shot-peerhome')
                assert 'shot-peerhome peer active=true texture=cloth' in log()
                peer.close()
                lab.peers.remove(peer)
                yard.send(lab,'list','There are 1 of a max',20)
                time.sleep(1)
                peer,_=t.enter(lab,'QdOther',2,True)
                yard.send(lab,'tp QdOther 6.5 71 8.5 0 0','Teleported QdOther',25)
                expect('applied',6)
                scene('shot-peerreturn')
                assert 'shot-peerreturn peer active=true texture=cloth' in log()
                peer.command('ysm clear')
                peer.wait('已收起栖灯衣装',10)
                expect('resets',1)
                scene('shot-peerreset')
                scene('pick')
                expect('applied',7)
                scene('shot-peerpick')
                assert re.search('shot-peerpick self active=true texture=cloth .*model=qideng_maple ',log())
                yard.send(lab,'execute in qideng:sky run tp QdCity 0.5 97 102.0 180 6','Teleported QdCity',25)
                time.sleep(3)
                scene('shot-peersky')
                matched=re.search(r'shot-peersky folk=林汐 active=true texture=cloth .*model=qideng_linxi id=(\d+)',log())
                assert matched and 'shot-peersky listed=2 ' in log()
                assert 'shot-peersky folk=木槿' not in log()
                scene('skybook')
                wait('hidden MultiButtonDialogScreen world=true',5)
                scene('shot-skybio')
                scene('exit')
                scene('guide')
                assert 'guide hit '+matched.group(1) in log()
                wait('hidden .*ContainerScreen|QDLAB hidden .*ChestScreen',5)
                scene('shot-peerwarp')
                scene('close')
                scene('normal')
                scene('shot-peerskyplain')
                assert 'shot-peerskyplain listed=2 profiles=2 labels=0' in log()
                assert re.search('shot-peerskyplain actors=[1-6]',log())
                scene('residents')
                scene('shot-peerskyagain')
                assert 'shot-peerskyagain folk=林汐 active=true texture=cloth' in log()
                yard.send(lab,'execute in qideng:sky run tp QdCity 0.5 97 24.5 0 0','Teleported QdCity',25)
                time.sleep(2.5)
                scene('shot-peerplaza')
                for key in ('suli','vera','mia','barton','allen'):
                    assert re.search('shot-peerplaza folk=.* active=true texture=cloth .*model=qideng_'+key+' ',log()),key
                yard.send(lab,'execute in minecraft:overworld run tp QdCity 6.5 71 12.2 180 10','Teleported QdCity',25)
                time.sleep(3)
                scene('shot-peerland')
                assert 'shot-peerland folk=木槿·码头药师 active=true texture=cloth' in log()
                assert 'shot-peerland folk=林汐' not in log()
                assert 'shot-peerland listed=2 profiles=11 labels=0' in log()
                output('PASS six island roles, interaction, restore, dimension change and return')
                if args.tour:tour()
                scene('leave')
                expect('active',0)
                scene('shot-peerend')
                assert 'shot-peerend listed=2 profiles=2 labels=0' in log()
                assert 'shot-peerend self active=false' in log()
                assert status()['resets']==2
                for key in ('jade','maple','dusk'):
                    assert 'shot-peer'+key+' peer active=true texture=cloth' in log(),key
                assert 'shot-peerboth self active=true texture=cloth' in log()
                assert 'shot-peerreset peer active=false' in log()
                peer.close()
                lab.peers.remove(peer)
                yard.send(lab,'list','There are 1 of a max',20)
            finally:
                code=g.stop(p,tmp)
                output('client',code,[l[l.index("QDLAB"):] for l in log().splitlines() if 'QDLAB' in l][-8:])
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
