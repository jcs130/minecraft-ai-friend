"""Two ordinary protocol players create their own voices and phrases, then select each local profile."""
from companion_garden import *
from satchel import stored
import argparse,partner_views

def studio(v):
    return pick(v,ask(v,"伙伴","我的伙伴"),"自由定制","自由定制")
def home(v):
    return pick(v,ask(v,"伙伴","我的伙伴"),"预设伙伴","模型与人设")

def main(args):
    lab,udp=partner_views.prepare(args)
    cards=[row.split("\t") for row in args.role_cards.read_text("utf8").splitlines()]
    models={r[0]:r[1] for r in (line.split("\t") for line in (args.art_directory/"manifest.tsv").read_text("utf8").splitlines())}
    assert 1<=len(cards)<=8 and len(cards)==len(models)
    welcome="一碗橘子冰，半日好光景。"
    habit="外冷内热，说话有时会带一句冷笑话。"
    try:
        with lab.run():
            p,v=t.enter(lab)
            p.command("partner role 2");p.wait("旅店学徒")
            time.sleep(2)
            actor,_,job,_=partner(lab,p)
            stock=stored(lab,actor)
            page=studio(v)
            assert "QdCity的伙伴" in str(page)
            edit=pick(v,page,"见面语","写下见面语")
            press(v,edit,"保存见面语",welcome)
            page=v.page("自由定制")
            assert "半日好光景" in str(page)
            edit=pick(v,page,"说话习惯","写下说话习惯")
            press(v,edit,"保存说话习惯",habit)
            page=v.page("自由定制")
            assert "外冷内热" in str(page)
            pair=pick(v,page,"切换男女搭配","切换男女搭配")
            assert "换成男声搭配" in str(pair),str(pair)[:500]
            page=pick(v,pair,"换成男声搭配","自由定制")
            assert "男" in str(page) and "半日好光景" in str(page)
            voices=pick(v,page,"挑选声音","挑选声音")
            assert "同声部 51 种" in str(voices)
            detail=pick(v,voices,"当前搭配默认声","听听这套声音")
            assert "男" in str(detail)
            time.sleep(1.8)
            p.say("伙伴，你好")
            p.wait("半日好光景",7)
            print("PASS custom first line, manner, male pairing on a female default role, 51 matching voices",flush=True)
            q,w=t.enter(lab,"QdOther",2)
            q.command("partner role 2");q.wait("旅店学徒")
            time.sleep(1.7)
            check=studio(w)
            assert "半日好光景" not in str(check) and "外冷内热" not in str(check)
            assert "同声部 60 种" in str(pick(w,check,"挑选声音","挑选声音"))
            depart(lab,q,1)
            print("PASS defaults and 60 matching voices remain private for a second account",flush=True)
            for key,alias,mood,voice,look,origin,wish,portrait,first,again,topics,answer in cards:
                detail=pick(v,home(v),models[key],"立体试衣间")
                assert alias in str(detail)
                role=pick(v,detail,"整套采用","行装与名字")
                assert alias in str(role) and ("女" if int(look)<4 else "男") in str(role)
                time.sleep(2.1)
                p.say(alias+"，你好")
                p.wait(first[:4],7)
                time.sleep(2.1)
                p.say(alias+"，聊聊"+topics.split("|")[0]+"吧")
                p.wait(answer[:5],8)
                assert stored(lab,actor)==stock and partner(lab,p)[2]==job
                print("PASS identity",alias,voice,"own greeting and subject, same job and independent satchel",flush=True)
            page=pick(v,studio(v),"恢复独立搭配","自由定制")
            assert "男" in str(page) and "外冷内热" in str(page)
            depart(lab,p,0)
        with lab.run():
            p,v=t.enter(lab,again=True)
            time.sleep(2)
            page=studio(v)
            assert all(word in str(page) for word in ("男","半日好光景","外冷内热"))
            pair=pick(v,page,"切换男女搭配","切换男女搭配")
            page=pick(v,pair,"换成女声搭配","自由定制")
            assert "女" in str(page) and "半日好光景" in str(page)
            assert stored(lab,actor)==stock and partner(lab,p)[2]==job
            print("PASS restart, independent lines kept after all profiles and two pairing changes",flush=True)
            depart(lab,p,0)
        t.clean(lab,("半日好光景","外冷内热","聊聊白米饭"))
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":
    cli=argparse.ArgumentParser()
    for opt in ["--art-directory","--role-cards","--cache"]:cli.add_argument(opt,type=Path,required=True)
    cli.add_argument("--accept-eula",action="store_true",required=True)
    args=cli.parse_args()
    args.cache=args.cache.resolve()
    main(args)
