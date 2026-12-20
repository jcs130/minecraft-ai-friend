"""Three families and a real issuer. Every button travels over protocol 777."""
from routes import *
import expeditions


def pick(v,group,title,*,page=None,later=False,ready=True):
    if not page:
        press(v,roster(v),"今日轮值")
        page=v.page("轮值六选")
    press(v,page,"轮值分类册")
    press(v,v.page("轮值分类册"),group)
    listing=v.page("轮值  ·  "+group)
    if later:
        press(v,listing,"下一页")
        listing=v.page("轮值  ·  "+group)
    press(v,listing,title)
    call=v.page("查看条件")
    if not ready:return call
    press(v,call,"签下委托")
    return v.page("公会委托")


def settle(lab,p,v):
    travel(lab,p.name,(-44,75,-14))
    page=current(v)
    press(v,page,"签收报酬")
    return v.page("已结算")


def issue(lab,p,v):
    artificial(lab)
    lab.send("time set 1000")
    lab.send("weather clear")
    travel(lab,p.name,(-44,75,-14))
    page=ask(v,"阿莉娅","今天谁轮值","轮值六选")
    assert "今日已办 0 类" in str(page)
    first=pick(v,"筹备","千灯花礼",page=page)
    give(lab,"poppy",8)
    press(v,first,"确认交付")
    done=v.page("签收报酬")
    press(v,done,"签收报酬")
    receipt=v.page("已结算")
    assert amount(lab,"poppy")==0 and saved(lab)[0]["pocket"]["POPPY"]==2
    press(v,receipt,"线索")
    locked=v.page("千灯灯谜")
    assert "需要 黄金" in str(locked) and "签下委托" not in str(locked["actions"])
    assert "明晨五时" in str(pick(v,"筹备","千灯花礼",ready=False))
    print("PASS flower delivery, next riddle locked by metal grade",flush=True)
    pick(v,"踏查","亡灵墓穴调查")
    travel(lab,p.name,SITES[1]["gate"])
    field(lab,1)
    here(lab,p,0)
    visit(lab,"r03")
    page=ask(v,"雨笺","我来复命","签收报酬")
    assert "亡灵墓穴调查" in str(page)
    press(v,page,"签收报酬")
    v.page("雨笺的回信")
    print("PASS physical gate, issuer found her rotating notice before her other work",flush=True)
    goal=pick(v,"试炼","初探苔穴")
    assert "在办" not in str(goal["actions"])
    expeditions.run(lab,p,v,SITES[0],0,1)
    field(lab,1)
    before=saved(lab)[0]["fame"]
    result=settle(lab,p,v)
    assert "声望 +6" in str(result)
    u=saved(lab)[0]
    assert u["fame"]==before+6 and u["lastFame"]=={"first_step":6,"flower_tithe":6,"undead_explorer":7}
    page=roster(v)
    assert "0 / 40" in str(page) and "3/36" in str(page)
    press(v,page,"今日轮值")
    assert "今日已办 3 类" in str(v.page("轮值六选"))
    print("PASS first tower floor counted, 3 families +20% on the third only, archives independent",flush=True)


if __name__=="__main__":local(issue)
