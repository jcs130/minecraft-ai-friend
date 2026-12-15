"""An actual pair earns a party receipt and cashes out only after withdrawing tower supplies."""
from dispatch import *
from party import point, health, hit
import expeditions


def tower(lab,p,v):
    q,w=t.enter(lab,"QdOther",2)
    artificial(lab,p.name); artificial(lab,q.name)
    sign(v,"饭桌与灯火","结伴练习")
    site=SITES[0]
    press(v,open_station(lab,p,v,site),"发起组队")
    leader=v.page("确认出发")
    press(w,open_station(lab,q,w,site),"加入队伍")
    expect(lab,runs=1,members=2,mobs=0)
    press(v,leader,"确认出发")
    for level,count in ((1,3),(2,4)):
        expect(lab,runs=1,members=2,mobs=count)
        travel(lab,q.name,site["rooms"][level-1]["center"])
        tag,body=point(lab,level)
        before=health(lab,tag)
        hit(w,body)
        assert health(lab,tag)<before
        fight(lab)
        p.wait("结算 · "); q.wait("结算 · ")
        if level==1:
            assert next(u["field"]["stage"] for u in saved(lab) if "field" in u)==0
            press(v,menu(v,"同行","trial"),"继续前行")
    assert next(u["field"]["stage"] for u in saved(lab) if "field" in u)==1
    page=menu(v,"同行","trial")
    press(v,page,"离开本次")
    press(v,v.page("收队"),"确认离队")
    depart(lab,q,1)
    expect(lab,runs=0,members=0,mobs=0,tickets=0)
    press(v,current(v),"领取试炼物资")
    box=v.page("个人箱")
    assert "✦" in str(box["actions"])
    press(v,box,"铜锭")
    v.page("个人箱")
    assert amount(lab,"copper_ingot")==4
    print("PASS party second floor only, real withdrawal of four tower ingots",flush=True)
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"签收报酬")
    v.page("回信")
    users=saved(lab)
    assert sum(u["repeat"].get("companion_trial",0) for u in users)==1
    assert all("cooperation_basic" in u["certificates"] for u in users)
    print("PASS both contributed, exactly one opted in and was paid",flush=True)


def ruin(lab,p,v):
    artificial(lab)
    sign(v,"遗迹档案","沙冕王陵")
    site=next(s for s in SITES if s["id"]=="sunken_dynasty")
    expeditions.run(lab,p,v,site,0)
    field(lab,1)
    give(lab,"paper",4)
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"确认交付")
    press(v,v.page("签收报酬"),"签收报酬")
    v.page("兰芷的回信")
    assert saved(lab)[0]["repeat"]=={"sunken_dynasty_clear":1} and town(lab)["stocks"]["PAPER"]>=4
    print("PASS three rooms, actual paper handover and priest's reply",flush=True)


if __name__=="__main__":
    if "--ruin" in sys.argv:
        sys.argv.remove("--ruin")
        local(ruin)
    else:local(tower)
