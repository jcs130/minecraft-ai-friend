"""Model-linked identities. Two ordinary authenticated 777 clients, restart and removal."""
from companion_garden import *
from contextlib import closing
from identity import persona
from satchel import stored
import argparse
import partner_views
from audition import voices

def linked(lab,actor):
    file=lab.home/"plugins/QidengAgents/partners.sqlite"
    with closing(sqlite3.connect(file.as_uri()+"?mode=ro",uri=True)) as db:
        return db.execute("SELECT slot FROM companion_link WHERE actor=?",(actor,)).fetchone()

def pickset(v,role,label,external):
    choices=pick(v,role,"模型与人设","模型与人设")
    return pick(v,choices,label,"立体试衣间" if external else "整套人设")

def main(args):
    custom=args.art_directory is not None
    label="青枝药囊"
    name,temper,slot,voice="露葵","温柔","base2","藏书编目员"
    if custom:
        rows=[r.split("\t") for r in (args.art_directory/"manifest.tsv").read_text("utf8").splitlines()]
        cards=[r.split("\t") for r in args.role_cards.read_text("utf8").splitlines()]
        slot,name,mood,key,look,origin,wish=cards[0][:7]
        label=next(r[1] for r in rows if r[0]==slot)
        voice=voices()[key][3]
        temper={"WITTY":"俏皮","STEADY":"沉稳","CURIOUS":"好奇","BRIEF":"寡言","KIND":"温柔","SUNNY":"开朗"}[mood]
    lab,udp=partner_views.prepare(args) if custom else t.prepare(args)
    try:
        with lab.run():
            p,v=t.enter(lab)
            p.command("partner role 5");p.wait("修桥匠")
            p.command("partner name 栗子");p.wait("栗子 ·")
            time.sleep(1.4)
            actor=partner(lab,p)[0]
            stock=stored(lab,actor)
            page=pick(v,ask(v,"伙伴","我的伙伴"),"伙伴人设","伙伴人设")
            press(v,pick(v,page,"写下心愿","写下心愿"),"保存心愿","想在北岸建个木屋。")
            page=v.page("伙伴人设")
            base=persona(lab,p)
            role=pick(v,page,"行装与名字","行装与名字")
            proposed=pickset(v,role,label,custom)
            assert all(x in str(proposed) for x in (name,temper,voice)),str(proposed["body"])[:390]
            assert linked(lab,actor) is None
            role=pick(v,proposed,"整套采用","行装与名字")
            assert name in str(role) and voice in str(role) and "修桥匠" in str(role)
            assert linked(lab,actor)==(slot,) and partner(lab,p)==(actor,1,4,"栗子")
            profile=pick(v,role,"伙伴人设","伙伴人设")
            assert temper in str(profile) and "北岸建个木屋" not in str(profile)
            profile=pick(v,pick(v,profile,"选择性格","选择性格"),"开朗","伙伴人设")
            press(v,pick(v,profile,"改写来历","写下来历"),"保存来历","我住过云津里的灯楼。")
            profile=v.page("伙伴人设")
            press(v,pick(v,profile,"换个小名","怎样称呼你"),"用这个小名","小满")
            assert "小满" in str(v.page("我的伙伴"))
            time.sleep(1.7)
            p.say("小满，你以前是做什么的？")
            p.wait("住过云津里的灯楼")
            print("PASS one choice applied matching voice, temperament and name across job; typed name and story work",flush=True)
            q,w=t.enter(lab,"QdOther",2)
            other=pick(w,ask(w,"伙伴","我的伙伴"),"行装与名字","行装与名字")
            fresh=pickset(w,other,label,custom)
            assert name in str(fresh) and "小满" not in str(fresh)
            other=pick(w,fresh,"整套采用","行装与名字")
            assert name in str(other) and "灯楼" not in str(other)
            depart(lab,q,1)
            role=pick(v,ask(v,"伙伴","我的伙伴"),"行装与名字","行装与名字")
            role=pick(v,pickset(v,role,"松风行装",False),"整套采用","行装与名字")
            assert "渡川" in str(role) and "小满" not in str(role)
            role=pick(v,pickset(v,role,label,custom),"整套采用","行装与名字")
            assert "小满" in str(role) and "住过云津里的灯楼" in str(role)
            assert stored(lab,actor)==stock and persona(lab,p)==base
            print("PASS independent saved model edits, same actor, other owner unaffected, no stock or base persona change",flush=True)
            depart(lab,p,0)
        with lab.run():
            p,v=t.enter(lab,again=True)
            time.sleep(1.8)
            role=pick(v,ask(v,"伙伴","我的伙伴"),"行装与名字","行装与名字")
            assert "小满" in str(role) and voice in str(role)
            profile=pick(v,role,"伙伴人设","伙伴人设")
            assert "开朗" in str(profile)
            role=pick(v,profile,"恢复原设定","行装与名字")
            assert "栗子" in str(role) and "修桥匠" in str(role)
            assert "北岸建个木屋" in str(pick(v,role,"伙伴人设","伙伴人设"))
            assert stored(lab,actor)==stock and linked(lab,actor) is None
            print("PASS restart and original alias, job, wish and stock restored",flush=True)
            depart(lab,p,0)
        t.clean(lab,("想在北岸建个木屋","我住过云津里的灯楼"))
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--art-directory",type=Path)
    cli.add_argument("--role-cards",type=Path)
    cli.add_argument("--cache",type=Path,required=True)
    cli.add_argument("--accept-eula",action="store_true",required=True)
    args=cli.parse_args()
    if bool(args.art_directory)!=bool(args.role_cards):cli.error("supply the pair or neither")
    args.cache=args.cache.resolve()
    main(args)
