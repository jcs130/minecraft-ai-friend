"""Local only, pinned 26.3 client, optional YSM and a real virtual controller."""
from companion_garden import *
import argparse
import pad
import shutil

def prepare(opts):
    lab,udp=t.prepare(opts,wardrobe=True)
    if opts.art_directory:
        source=opts.art_directory.resolve(strict=True)
        installed=lab.home/"plugins/QidengWardrobe/companions"
        installed.mkdir(parents=True)
        for name in ("manifest.tsv","NOTICE.txt"):shutil.copyfile(source/name,installed/name)
        for row in (source/'manifest.tsv').read_text('utf-8').splitlines():
            sha=row.split('\t')[0]
            assert len(sha)==64 and all(c in "0123456789abcdef" for c in sha)
            assert hashlib.sha256((source/(sha+'.bin')).read_bytes()).hexdigest()==sha
            shutil.copyfile(source/(sha+'.bin'),installed/(sha+'.bin'))
    return lab,udp

def view(lab,tmp,scene,log):
    scene("joy-connect",10)
    def press(keys):
        for key in keys.split():scene('joy-'+key,.7)
    def shot(label,title=""):
        scene("shot-"+label,1.3)
        lines=[l.split("QDLAB ",1)[1] for l in log().splitlines() if "QDLAB " in l and "shot-"+label in l]
        print("SCENE",label,[l for l in lines if "folk=" not in l or "麦芽" in l],flush=True)
        assert any("recorded shot-"+label in l for l in lines)
        if title:assert "QDLAB screen shot-"+label+" "+title in log(),label
    def near():
        t._move(lab,"8.5 71 12.2 180 8")
        yard.send(lab,"tp @e[tag=qd_private_companion,limit=1] 8.5 71 9.4 0 0","Teleported")
        time.sleep(2)
    lab.send("time set 2000")
    lab.send("weather clear")
    scene("pet-smith",2)
    scene("pet-baker",2)
    scene("pet-nickname",2)
    near()
    shot("buddy")
    scene("receive",5)
    scene("residents",4)
    scene("pet-watch",.8)
    shot("peerbuddy")
    assert "shot-peerbuddy folk=麦芽·旅店学徒 active=true texture=cloth disabled=false model=qideng_buddy1" in log()
    scene("pet-tap")
    assert "pet-tap hit" in log()
    shot("buddyhome","我的伙伴")
    press("down down")
    shot("buddyfocus","我的伙伴")
    scene("pet-tailor")
    shot("tailor","行装与名字")
    scene("pet-voice")
    shot("timbres","挑选声音")
    scene("exit")
    scene("pet-open")
    scene("pet-tailor")
    scene("pet-skin")
    scene("pet-dress",2)
    shot("mylook","挑选外观")
    scene("exit")
    near()
    scene("pet-watch",.65)
    shot("peeroutfit")
    assert "shot-peeroutfit folk=麦芽·旅店学徒 active=true texture=cloth disabled=false model=qideng_buddy2" in log()
    if args.art_directory:
        ids={row.split('\t')[1]:"x"+row[:15] for row in (args.art_directory/"manifest.tsv").read_text("utf8").splitlines()}
        for label,model in (("cormy",ids["可米·橘灯"]),("drone",ids["巡风无人机"]),("standard","buddy2")):
            scene("pet-open")
            scene("pet-tailor")
            scene("pet-skin")
            scene("pet-extra")
            scene("pet-"+label,2)
            shot("panel"+label,"特别行装")
            scene("exit")
            near()
            scene("pet-watch",.65)
            shot("peer"+label)
            assert "shot-peer"+label+" folk=麦芽·旅店学徒 active=true texture=cloth disabled=false model=qideng_"+model in log()
            scene("pet-tap")
            shot("tap"+label,"我的伙伴")
            scene("exit")
    scene("pet-open")
    scene("pet-book")
    shot("diary","同行手记")
    scene("exit")
    scene("pet-open")
    scene("pet-cook")
    shot("cook","伙伴工坊")
    scene("exit")
    scene("pet-open")
    scene("pet-stock")
    shot("satchel")
    scene("close")
    scene("normal",2)
    shot("peerplain")
    assert "shot-peerplain folk=麦芽·" not in log()
    scene("pet-rest",2)
    yard.require_count(lab,"@e[tag=qd_private_companion]",0)
    scene("pet-call",2)
    scene("leave",2)
    print("PASS wardrobe, physical right-click, controller focus, native panels, switch outfit and restore",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--art-directory",type=Path,help="optional compiled project art for two extra appearances")
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path,required=True)
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    pad.run(args,args.client_home,view,setup=prepare)
