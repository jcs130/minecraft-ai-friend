"""Protocol 777: owner-only projection, name and appearance, no anonymous access, real resource pack."""
from companion_garden import *
from life_check import _single

def read_style(lab,p):
    file=lab.home/"plugins/QidengAgents/partners.sqlite"
    actor,_,role,_=partner(lab,p)
    with sqlite3.connect(file.as_uri()+"?mode=ro",uri=True) as db:
        return db.execute("SELECT outfit,voice FROM companion_outfits WHERE actor=? AND role=?",(actor,role)).fetchone()

def run(lab,udp):
    try:
        with lab.run():
            p,v=t.enter(lab)
            time.sleep(2.1)
            actor,_,index,_=partner(lab,p)
            uid=_single(lab,"qd_private_companion")
            v.check_face(uid,"buddy"+str(index),False)
            print("PASS owner-only same body Mannequin on a plain client",flush=True)
            v.pack(True)
            v.check_face(uid,"buddy"+str(index),True)
            print("PASS original pack with personal skin",flush=True)
            p.command("partner role 2")
            p.wait("旅店学徒")
            uid=_single(lab,"qd_private_companion")
            v.check_face(uid,"buddy1",True)
            pane=ask(v,"伙伴","我的伙伴")
            page=pick(v,pane,"行装与名字","行装与名字")
            looks=pick(v,page,"挑选外观","挑选外观")
            assert "青枝药囊" in str(looks) and "铜扣工装" not in str(looks)
            trial=pick(v,looks,"青枝药囊","试穿行装")
            assert uid==_single(lab,"qd_private_companion")
            looks=pick(v,trial,"穿上这套","挑选外观")
            change=_single(lab,"qd_private_companion")
            assert uid!=change and read_style(lab,p)==(2,"suli")
            v.check_face(change,"buddy2",True)
            print("PASS changed clothes, retained job, voice and owner",flush=True)
            pane=pick(v,looks,"返回行装","行装与名字")
            tones=pick(v,pane,"挑选声音","挑选声音")
            assert "梨园分拣员" in str(tones)
            assert "铁匠铺师傅" not in str(tones)
            view=pick(v,tones,"面包师","听听这套声音")
            press(v,view,"用这个声音")
            p.wait("已记住这套行装和音色")
            role=v.page("行装与名字")
            assert "面包师" in str(role) and read_style(lab,p)==(2,"r10")
            name=pick(v,role,"换个小名","怎样称呼你")
            press(v,name,"用这个小名","云朵")
            p.wait("云朵 · 旅店学徒")
            v.page("我的伙伴")
            assert partner(lab,p)==(actor,1,1,"云朵")
            assert read_style(lab,p)==(2,"r10")
            print("PASS recommended same-gender voice and native nickname",flush=True)
            p.command("partner role 5");p.wait("修桥匠")
            male=_single(lab,"qd_private_companion")
            v.check_face(male,"buddy4",True)
            pane=ask(v,"伙伴","我的伙伴")
            role=pick(v,pane,"行装与名字","行装与名字")
            tones=pick(v,role,"挑选声音","挑选声音")
            assert "城门修鞋匠" in str(tones) and "梨园分拣员" not in str(tones)
            p.command("partner role 2");p.wait("旅店学徒")
            assert read_style(lab,p)==(2,"r10")
            change=_single(lab,"qd_private_companion")
            v.check_face(change,"buddy2",True)
            t.cmd(p,"pack off","已恢复原版人物")
            v.check_face(change,"buddy2",False)
            print("PASS gender switching, per-job choices and pack rollback",flush=True)
            q,w=t.enter(lab,"QdOther",2)
            time.sleep(1.5)
            assert change not in w.kinds,"private appearance leaked"
            other=[key for key,n in w.window.entities.items() if b"qd_buddy" in w.faces.get(n,b"")]
            assert len(other)==1 and other[0] not in v.kinds
            print("PASS both viewers see exactly their own partner",flush=True)
            depart(lab,q,1);depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":run(*t.prepare(yard.base.options()))
