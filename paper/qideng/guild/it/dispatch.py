"""Original public job, native menus, stock receipt and physical movement. Local QdCity only."""
from market import *


def roster(v):
    return menu(v,"旧城手帖","jobs")


def card(v,group,label,*,page=None):
    press(v,page or roster(v),group)
    options=v.page(group)
    press(v,options,label)
    return v.page("查看条件")


def sign(v,group,label,*,page=None):
    press(v,card(v,group,label,page=page),"签下委托")
    return v.page("第 1 /")


def current(v):
    page=roster(v)
    press(v,page,"在办 ·")
    return v.page("公会委托")


def field(lab,stage,seconds=8):
    return inspect(lab,lambda rows:rows and rows[0].get("field",{}).get("stage")==stage,seconds)[0]["field"]


def run(lab,p,v):
    artificial(lab)
    travel(lab,p.name,(-44,75,-14))
    front=ask(v,"阿莉娅","我想看看公会委托","旧城手帖")
    assert "0 / 40" in str(front)
    panel=sign(v,"遗迹档案","遗迹见闻",page=front)
    assert "亡灵墓穴" in str(panel)
    entry=field(lab,0)
    press(v,panel,"查看集结点")
    press(v,v.page("亡灵墓穴"),"乘驿车前往")
    p.wait("已到亡灵墓穴",seconds=23)
    item=field(lab,1)
    assert entry["ticket"]==item["ticket"]
    give(lab,"torch",8)
    assert "确认交付" not in str(current(v)["actions"])
    print("PASS signed at hall, rode to actual camp and no remote delivery",flush=True)


def finish(lab,p,v):
    travel(lab,p.name,(-44,75,-14))
    panel=ask(v,"阿莉娅","我来交公会单","确认交付")
    before=town(lab)["stocks"].get("TORCH",0)
    press(v,panel,"确认交付")
    check=v.page("签收报酬")
    press(v,panel,"确认交付")
    time.sleep(.35)
    assert amount(lab,"torch")==0 and town(lab)["stocks"]["TORCH"]==before+8 and v.pages.empty()
    press(v,check,"签收报酬")
    receipt=v.page("沙色印章")
    press(v,check,"签收报酬")
    time.sleep(.3)
    u=saved(lab)[0]
    assert "field" not in u and u["repeat"]=={"ruins_journal":1} and v.pages.empty()
    assert u["fame"]==12 and u["pocket"]=={"EMERALD":5,"EXPERIENCE_BOTTLE":3}
    assert "survey_basic" in u["certificates"] and "inventory_basic" in u["certificates"]
    press(v,receipt,"线索 ·")
    panel=v.page("黄沙下的旧纹章")
    assert "柳墨" in str(panel)
    page=card(v,"遗迹档案","遗迹见闻")
    assert "签下委托" not in str(page["actions"]) and "明晨五时" in str(page)
    print("PASS restart, exact debit, no duplicate settlement, new patron and daily gate",flush=True)
    sign(v,"饭桌与灯火","登高看日落")
    lab.send("fill 12 123 23 27 123 29 minecraft:stone")
    travel(lab,p.name,(14,124,24))
    time.sleep(2.0)
    assert field(lab,0)["job"]=="hill_walk"
    p._guard()
    p._send(0x0d)
    for i in range(1,31):
        p._send(0x1f,struct.pack(">dddffB",14.5+i*.18,124.,24.5,-90.,0.,1))
        p._send(0x0d)  # protocol 777 client tick completed
        time.sleep(.06)
    field(lab,1)
    panel=current(v)
    assert "签收报酬" not in str(panel["actions"]) and "指向西街" in str(panel)
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"签收报酬")
    receipt=v.page("图上的远行")
    press(v,receipt,"线索")
    press(v,v.page("图上的远行"),"签下委托")
    p.wait("请把探险地图")
    assert "field" not in saved(lab)[0]
    print("PASS no peak by teleport, actual horizontal walking credited, no map refused",flush=True)


def local(first,second=None):
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            first(lab,p,v)
            depart(lab,p,0)
            if second:yard.send(lab,"save-all flush","Saved the game",65)
        if second:
            signed=saved(lab)[0]["field"]
            with lab.run():
                loaded(lab)
                p,v=t.enter(lab,again=True)
                assert saved(lab)[0]["field"]==signed
                second(lab,p,v)
                depart(lab,p,0)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":local(run,finish)
