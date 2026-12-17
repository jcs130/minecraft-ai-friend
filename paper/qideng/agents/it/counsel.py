"""Real ordinary 777 clients, personal preferences and an opt-in loopback planner. No production identities."""
from companion_garden import *
from contextlib import closing
from letters import add,letter
from satchel import stored

def likes(lab,actor):
    db=lab.home/"plugins/QidengAgents/partners.sqlite"
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)) as conn:
        return conn.execute("SELECT topics FROM companion_likes WHERE actor=?",(actor,)).fetchone()

def chat(v):
    panel=ask(v,"伙伴","我的伙伴")
    return pick(v,panel,"说说话","灯下说说话")

def whisper(v):
    return pick(v,chat(v),"悄悄话","灯下悄悄话")

def run(lab,udp):
    try:
        with lab.run():
            p,v=t.enter(lab)
            time.sleep(1.6)
            actor=partner(lab,p)[0]
            stock=stored(lab,actor)
            p.command("partner name 麦芽");p.wait("麦芽 ·")
            story=pick(v,ask(v,"伙伴","我的伙伴"),"伙伴人设","伙伴人设")
            wish=pick(v,story,"写下心愿","写下心愿")
            press(v,wish,"保存心愿","我想和你一起看春天的桃花。")
            v.page("伙伴人设")
            page=whisper(v)
            press(v,page,"你的心愿")
            assert "春天的桃花" in str(v.page("伙伴的回答"))
            time.sleep(1.85)
            p.say("麦芽，我喜欢樱花和蓝色。")
            p.wait("我会记得的")
            assert likes(lab,actor)==("蓝色、樱花",),likes(lab,actor)
            time.sleep(1.9)
            p.say("伙伴，你还记得我喜欢什么颜色吗？")
            p.wait("我还记得，你喜欢蓝色。")
            other,w=t.enter(lab,"QdOther",2)
            assert likes(lab,partner(lab,other)[0]) is None
            time.sleep(1.8)
            other.say("伙伴，我最喜欢什么颜色？")
            other.wait("还没跟我说过")
            assert likes(lab,partner(lab,other)[0]) is None
            depart(lab,other,1)
            print("PASS named and generic address, authored wish, stored terms and isolation",flush=True)
            start=t.stats(lab)
            page=whisper(v)
            press(v,page,"说给你听","想和我一起去看花吗？")
            result=v.page("伙伴的回答")
            assert ("还想说什么" in str(result) or "等你选好" in str(result)) and stored(lab,actor)==stock
            end=t.stats(lab)
            if t.LOCAL:
                assert end['companion']>start['companion'],(start,end)
            else:assert end['companion']==0
            print("PASS private advice, no action, local model answers",end["companion"],flush=True)
            time.sleep(1.8)
            buddy=add(v,"buddy","麦芽")
            press(v,buddy,"写给 麦芽","我喜欢喝热茶。")
            answer=v.page("写给 麦芽")
            assert "你喜欢热茶" in str(answer),str(answer["body"])[:320]
            assert likes(lab,actor)==("蓝色、热茶、樱花",)
            time.sleep(1.8)
            p.say("麦芽，我不喜欢樱花了。")
            p.wait("不再把樱花")
            assert likes(lab,actor)==("蓝色、热茶",)
            time.sleep(1.8)
            p.say("麦芽，我喜欢种地。")
            p.wait("我会记得的")
            assert likes(lab,actor)==("蓝色、热茶、种地",)
            print("PASS approved companion mail, selective forgetting, no work dispatch for a preference",flush=True)
            depart(lab,p,0)
        with lab.run():
            p,v=t.enter(lab,again=True)
            time.sleep(1.7)
            assert partner(lab,p)[0]==actor
            p.say("麦芽，我喜欢喝什么？")
            p.wait("我还记得，你喜欢热茶。")
            menu=pick(v,whisper(v),"我的喜好","我的喜好")
            assert "蓝色、热茶" in str(menu)
            confirm=pick(v,menu,"清除喜好","忘记喜好")
            done=pick(v,confirm,"确定清除","我的喜好")
            assert likes(lab,actor) is None and "还没记下" in str(done)
            assert stored(lab,actor)==stock
            print("PASS restart, explicit erase, companion inventory unchanged",flush=True)
            depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":run(*t.prepare(yard.base.options(),local=t.LOCAL))
