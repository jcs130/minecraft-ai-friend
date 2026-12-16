"""Local only, pinned 26.3 client, optional YSM and a real virtual controller."""
from companion_garden import *
import argparse
import re
import pad
import shutil

def prepare(opts):
    lab,udp=t.prepare(opts,wardrobe=True)
    if getattr(opts,"role_cards",None):
        folder=lab.home/"plugins/QidengAgents"
        folder.mkdir(exist_ok=True)
        shutil.copyfile(opts.role_cards.resolve(strict=True),folder/"model-roles.tsv")
    if opts.art_directory:
        source=opts.art_directory.resolve(strict=True)
        installed=lab.home/"plugins/QidengWardrobe/companions"
        installed.mkdir(parents=True)
        for name in ("manifest.tsv","NOTICE.txt"):shutil.copyfile(source/name,installed/name)
        for row in (source/'manifest.tsv').read_text('utf-8').splitlines():
            columns=row.split('\t')
            sha=columns[0]
            assert len(sha)==64 and all(c in "0123456789abcdef" for c in sha)
            name=sha+('.ysm' if len(columns)==6 else '.bin')
            assert hashlib.sha256((source/name).read_bytes()).hexdigest()==sha
            shutil.copyfile(source/name,installed/name)
            if len(columns)==6:
                cache=sha+".qdc"
                assert hashlib.sha256((source/cache).read_bytes()).hexdigest()==columns[5]
                shutil.copyfile(source/cache,installed/cache)
    return lab,udp

def check_focus(log,first_title=None):
    """Confirm the selected button after D-pad navigation on the actual client."""
    assert "Controller connected: 'Qideng Lab Gamepad'" in log
    expected={"account":"工作模式","studio":"换个小名","buddyfocus":"工作模式"}
    if first_title:
        expected.update(sets=first_title,cardseta="试穿 12 秒",homeseta="工作模式")
    for label,title in expected.items():
        key="QDLAB selected shot-"+label+" "
        labels=[line.split(key,1)[1] for line in log.splitlines() if key in line]
        assert len(labels)==1 and title in labels[0],(label,title,labels)
        if label in ("account","studio","buddyfocus"):
            assert any(0xe070<=ord(c)<=0xe075 for c in labels[0]),(label,"missing companion button art")
    print("PASS controller focused",len(expected),"intended buttons",flush=True)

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
        t._move(lab,"8.5 71 11.85 180 8")
        yard.send(lab,"tp @e[tag=qd_private_companion,limit=1] 8.5 71 9.4 0 0","Teleported")
        time.sleep(2)
    lab.send("time set 2000")
    lab.send("weather clear")
    scene("pet-smith",2)
    scene("pet-baker",2)
    scene("pet-open")
    press("down down")
    shot("account","我的伙伴")
    press("a")
    shot("workdirect","工作模式")
    press("b")
    scene("pet-open")
    scene("pet-home-studio")
    press("down down")
    shot("studio","自由定制")
    scene("exit")
    scene("pet-nickname",2)
    near()
    shot("buddy")
    scene("receive",5)
    scene("residents",4)
    scene("pet-watch",.8)
    shot("peerbuddy")
    assert "shot-peerbuddy folk=麦芽·旅店学徒 active=true texture=cloth disabled=false model=actors/qideng_buddy1" in log()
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
    shot("closet","挑选外观")
    scene("pet-dress",1)
    shot("tryon","试穿行装")
    scene("pet-apply",2)
    shot("mylook","挑选外观")
    scene("exit")
    near()
    scene("pet-watch",.65)
    shot("peeroutfit")
    assert "shot-peeroutfit folk=麦芽·旅店学徒 active=true texture=cloth disabled=false model=actors/qideng_buddy2" in log()
    if args.art_directory:
        rows=[line.split('\t') for line in (args.art_directory/"manifest.tsv").read_text("utf8").splitlines()]
        ids={row[1]:"x"+row[0][:15] for row in rows}
        styles={"x"+row[0][:15]:row[4] if len(row)==6 else "cloth" for row in rows}
        assert len(ids)==len(rows)>=2
        before="peeroutfit"
        # The public four-person collection has no private drone. Exercise the
        # special drone button when present and restore the base skin in both cases.
        choices=[(r[1],ids[r[1]]) for r in rows if r[1]!="巡风无人机" and r[2]!="男"]
        assert choices,"include a female or unisex outfit for the apprentice's timed fitting"
        if "巡风无人机" in ids:
            choices.append(("巡风无人机",ids["巡风无人机"]))
        choices.append(("","buddy2"))
        for i,(title,model) in enumerate(choices):
            label="standard" if not title else "drone" if title=="巡风无人机" else "fit" if i==0 else "fit"+chr(ord("a")+i-1)
            (tmp/"test-garment.lab").write_text(title,"utf8")
            scene("pet-open")
            scene("pet-tailor")
            scene("pet-skin")
            scene("pet-extra")
            scene("pet-first" if label.startswith("fit") else "pet-"+label,1)
            if label!="standard":
                shot("detail"+label,"立体试衣间")
                scene("pet-trial",.8)
                scene("pet-watch",.7)
                shot("peertry"+label)
                def entity(tag):
                    match=re.search("shot-"+tag+r" folk=麦芽·旅店学徒 active=true texture=([\w.-]+) disabled=false model=(?:actors/)?qideng_(\w+) id=(\d+)",log())
                    assert match and match[1]==styles.get(match[2],"cloth"),tag
                    return match[2],match[3]
                previous=entity(before)
                trial=entity("peertry"+label)
                assert trial==(model,previous[1]),(trial,previous)
                if label=="fit":
                    time.sleep(11)
                    shot("peerrestored")
                    assert entity("peerrestored")==previous
                    scene("pet-open")
                    scene("pet-tailor")
                    scene("pet-skin")
                    scene("pet-extra")
                    scene("pet-first")
                    scene("pet-trial",.8)
                    scene("pet-watch",.6)
                scene("pet-tap")
                shot("confirm"+label,"立体试衣间")
                scene("pet-apply",2)
            shot("panel"+label,"特别行装")
            scene("exit")
            near()
            scene("pet-watch",.65)
            shot("peer"+label)
            assert "shot-peer"+label+" folk=麦芽·旅店学徒 active=true texture="+styles.get(model,"cloth")+" disabled=false model="+("actors/" if model.startswith("buddy") else "")+"qideng_"+model in log()
            before="peer"+label
            scene("pet-tap")
            shot("tap"+label,"我的伙伴")
            scene("exit")
    if args.role_cards:
        presets=[r.split('\t') for r in args.role_cards.read_text('utf8').splitlines()]
        assert presets and len(presets)==len({r[0] for r in presets})
        assert {r[0] for r in presets}<={r[0] for r in rows},"profile absent from tested collection"
        scene("pet-open")
        scene("pet-tailor")
        for i,(digest,alias,*_) in enumerate(presets):
            label="set"+chr(ord("a")+i)
            model="x"+digest[:15]
            title=next(k for k,key in ids.items() if key==model)
            (tmp/"test-garment.lab").write_text(title,"utf8")
            (tmp/"test-alias.lab").write_text(alias,"utf8")
            scene("pet-sets")
            if i==0:
                press("down down")
                shot("sets","模型与人设")
            scene("pet-first")
            if i==0:press("down down")
            shot("card"+label,"立体试衣间")
            scene("pet-adopt",1.8)
            shot("done"+label,"行装与名字")
            scene("exit")
            near()
            scene("pet-linked-watch",.9)
            shot("peer"+label)
            assert "shot-peer"+label+" folk="+alias+"·旅店学徒 active=true texture="+styles[model]+" disabled=false model=qideng_"+model in log(),label
            scene("pet-tap")
            if i==0:press("down down")
            shot("home"+label,"我的伙伴")
            if i in (0,3):
                scene("pet-stock")
                shot("bag"+label)
                scene("close")
                scene("pet-chat")
                shot("chatface"+label)
                scene("exit")
                scene("pet-open")
            scene("pet-tailor")
        scene("pet-original")
        scene("exit",1.8)
        near()
        scene("pet-watch",.8)
        shot("peerbase")
        assert "shot-peerbase folk=麦芽·旅店学徒 active=true texture=cloth disabled=false model=actors/qideng_buddy2" in log()
        print("PASS full linked presets, matching texture, visible alias, native interaction, restore",flush=True)
    scene("pet-open")
    scene("pet-book")
    shot("diary","同行手记")
    scene("exit")
    scene("pet-open")
    scene("pet-profile")
    shot("about","伙伴人设")
    scene("pet-temper")
    shot("manner","选择性格")
    scene("exit")
    scene("pet-open")
    scene("pet-work")
    shot("work","工作模式")
    scene("pet-cook")
    shot("cook","伙伴工坊")
    scene("exit")
    scene("pet-open")
    scene("pet-stock")
    shot("satchel")
    scene("close")
    scene("pet-open")
    scene("pet-social")
    scene("pet-heart")
    shot("heart","灯下悄悄话")
    scene("pet-idea",2)
    shot("idea","伙伴的回答")
    scene("exit")
    scene("pet-me")
    shot("mycloset","我的衣橱")
    scene("pet-maple")
    shot("maple","我的衣橱")
    scene("pet-wear")
    shot("dressed","我的衣橱")
    scene("exit")
    shot("peerwear")
    assert "shot-peerwear self active=true texture=cloth disabled=false model=qideng_maple" in log()
    assert "shot-peerwear folk=麦芽·旅店学徒 active=true texture=cloth disabled=false model=actors/qideng_buddy2" in log()
    assert "Failed to prepare lazy model: qideng_" not in log()
    print("PASS native personal wardrobe distinct from partner and temporary fittings",flush=True)
    scene("normal",2)
    shot("peerplain")
    assert "shot-peerplain folk=麦芽·" not in log()
    scene("pet-rest",2)
    yard.require_count(lab,"@e[tag=qd_private_companion]",0)
    scene("pet-call",2)
    scene("leave",2)
    scene("pet-travel",5)
    yard.send(lab,"execute in qideng:sky if entity @a[name=QdCity,distance=..300]","Test passed")
    yard.send(lab,"execute in qideng:sky run tp QdCity 0.5 97 105.5 154 -4","Teleported")
    time.sleep(2)
    shot("skybooth")
    check_focus(log(),rows[0][1] if args.role_cards else None)
    print("PASS wardrobe, physical right-click, controller focus, native panels, switch outfit and restore",flush=True)

def mirror(lab,tmp,scene,log):
    """The observer is a stock 777 peer with no YSM channel. Only confirmed outfits are public."""
    rows=[line.split('\t') for line in (args.art_directory/"manifest.tsv").read_text("utf8").splitlines()]
    def look(row):
        return "texture="+(row[4] if len(row)==6 else "cloth")+" disabled=false model=qideng_x"+row[0][:15]
    def shot(label,title=None):
        scene("shot-"+label,1.3)
        assert "recorded shot-"+label in log()
        if title:assert "QDLAB screen shot-"+label+" "+title in log(),label
    def expect(label,who,style):
        token="shot-"+label+" "+who+" active=true "+style
        assert token in log(),token
    def choose():
        (tmp/"test-garment.lab").write_text(rows[0][1],"utf8")
        scene("pet-me")
        scene("my-extra")
        scene("pet-first")
    def nearby():
        yard.send(lab,"tp QdOther 9.5 71 9.5 0 4","Teleported QdOther")
        time.sleep(2.3)
    lab.send("time set 2000")
    lab.send("weather clear")
    scene("joy-connect",6)
    scene("pet-nickname",2)
    t._move(lab,"8.5 71 12.5 180 8")
    scene("receive",6)
    scene("residents",4)
    scene("personal",1.5)
    scene("mirror-front")
    choose()
    shot("mytry","我的试衣间")
    scene("pet-trial",1.4)
    shot("peerfront")
    expect("peerfront","self",look(rows[0]))
    scene("mirror-back")
    shot("peerback")
    expect("peerback","self",look(rows[0]))
    time.sleep(10.7)
    shot("peerend")
    expect("peerend","self","texture=cloth disabled=false model=qideng_dusk")
    choose()
    scene("pet-trial",1.3)
    scene("pet-me")
    shot("mysave","我的试衣间")
    scene("pet-apply")
    shot("myextras","特别衣装")
    scene("my-return")
    shot("mynew","我的衣橱")
    scene("exit")
    scene("mirror-end")
    print("PASS trial front/back, expiry, explicit save",flush=True)
    p,v=t.enter(lab,"QdOther",2)
    nearby()
    base=ask(v,"ysm","我的衣橱")
    assert "普通皮肤" in str(base)
    detail=pick(v,pick(v,base,"特别衣装","特别衣装"),rows[1][1],"我的试衣间")
    assert rows[1][3] in str(detail) and "试穿 12 秒" not in str(detail)
    after=pick(v,detail,"穿上这套","特别衣装")
    assert "已穿" in str(after)
    time.sleep(2)
    shot("peertwo")
    expect("peertwo","peer",look(rows[1]))
    expect("peertwo","self",look(rows[0]))
    depart(lab,p,1)
    p,v=t.enter(lab,"QdOther",2,again=True)
    nearby()
    base=ask(v,"ysm","我的衣橱")
    assert rows[1][1] in str(base)
    shot("peeragain")
    expect("peeragain","peer",look(rows[1]))
    expect("peeragain","self",look(rows[0]))
    cleared=pick(v,base,"恢复普通皮肤","我的衣橱")
    assert "普通皮肤" in str(cleared)
    time.sleep(2)
    shot("peerreset")
    assert "shot-peerreset peer active=true "+look(rows[1]) not in log()
    assert "shot-peerreset peer active=" in log()
    expect("peerreset","self",look(rows[0]))
    depart(lab,p,1)
    scene("pet-me")
    scene("my-undo")
    shot("myplain","我的衣橱")
    scene("exit",2)
    shot("peeroriginal")
    assert "shot-peeroriginal self active=true "+look(rows[0]) not in log()
    assert "Failed to prepare lazy model: qideng_" not in log()
    scene("leave",2)
    print("PASS vanilla chooser, two verified players, relog, independent local clothes and clearing",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--art-directory",type=Path,help="optional offline collection, at least two choices")
    parser.add_argument("--role-cards",type=Path,help="optional reviewed local persona table")
    parser.add_argument("--player-outfits",action="store_true",help="separate two-player trial and relog test")
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path,required=True)
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    if (args.player_outfits or args.role_cards) and not args.art_directory:parser.error("specify --art-directory")
    pad.run(args,args.client_home,mirror if args.player_outfits else view,setup=prepare)
