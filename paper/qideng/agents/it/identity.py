"""Personal identity is not a profession. Exercise long account names, privacy and restart."""
from companion_garden import *

def persona(lab,p):
    actor=partner(lab,p)[0]
    path=lab.home/"plugins/QidengAgents/partners.sqlite"
    with sqlite3.connect(path.as_uri()+"?mode=ro",uri=True) as db:
        return db.execute("SELECT temper,origin,wish FROM companion_identity WHERE actor=?",(actor,)).fetchone()


def run(lab,udp):
    name="QdLongAccount_01"
    assert len(name)==16
    story="我曾在河边开了一间花店。"
    wish="希望和伙伴一起种满樱花。"
    try:
        with lab.run():
            p,v=t.enter(lab,name)
            time.sleep(1.3)
            key=partner(lab,p)[0]
            page=ask(v,"伙伴","我的伙伴")
            assert name+"的伙伴" in str(page)
            assert partner(lab,p)[3]==""
            role=pick(v,page,"行装与名字","行装与名字")
            page=pick(v,role,"伙伴人设","伙伴人设")
            choices=pick(v,page,"选择性格","选择性格")
            page=pick(v,choices,"俏皮","伙伴人设")
            assert "俏皮" in str(page)
            origin=pick(v,page,"改写来历","写下来历")
            press(v,origin,"保存来历","https://example.invalid")
            p.wait("避免联系方式")
            origin=v.page("写下来历")
            assert persona(lab,p)==("WITTY","","")
            press(v,origin,"保存来历",story)
            page=v.page("伙伴人设")
            assert "开了一间花店" in str(page)
            goal=pick(v,page,"写下心愿","写下心愿")
            press(v,goal,"保存心愿",wish)
            page=v.page("伙伴人设")
            assert "种满樱花" in str(page)
            page=pick(v,page,"换个小名","怎样称呼你")
            press(v,page,"用这个小名","云雀")
            assert "云雀" in str(v.page("我的伙伴"))
            p.command("partner role 5");p.wait("云雀 · 修桥匠")
            p.command("partner ask work");p.wait(story)
            time.sleep(2)
            p.command("partner ask hello");p.wait("这回算我赢")
            assert partner(lab,p)==(key,1,4,"云雀")
            p.command("partner off");p.wait("已暂停伙伴随行")
            p.command("partner on");p.wait("已抵达")
            q,w=t.enter(lab,"QdOther",2)
            page=ask(w,"伙伴","我的伙伴")
            assert q.name+"的伙伴" in str(page) and "云雀" not in str(page)
            assert persona(lab,q) is None
            print("PASS owner name and separate nickname, tone, origin, wish, role and second owner",flush=True)
            depart(lab,q,1);depart(lab,p,0)
        with lab.run():
            p,v=t.enter(lab,name,again=True);time.sleep(1.3)
            assert partner(lab,p)==(key,1,4,"云雀")
            assert persona(lab,p)==("WITTY",story,wish)
            page=ask(v,"伙伴","我的伙伴")
            assert "云雀" in str(page)
            role=pick(v,page,"行装与名字","行装与名字")
            page=pick(v,role,"换个小名","怎样称呼你")
            page=pick(v,page,"恢复默认名字","我的伙伴")
            assert name+"的伙伴" in str(page)
            assert partner(lab,p)==(key,1,4,"") and persona(lab,p)==("WITTY",story,wish)
            print("PASS actual restart, reset name independently, full 16-character account",flush=True)
            depart(lab,p,0)
        t.clean(lab,(story,wish))
    finally:yard.base.assert_clean(lab)


if __name__=="__main__":run(*t.prepare(yard.base.options()))
