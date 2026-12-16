"""Exercise natural requests, real handovers and stock on an isolated Paper node."""
from expeditions import *
from chapters import visit


def town(lab):
    path=lab.home/"plugins/QidengGuild/guild.sqlite"
    with sqlite3.connect(path.as_uri()+"?mode=ro",uri=True) as db:
        return json.loads(db.execute("select data from guild_v1 where actor='town'").fetchone()[0])


def give(lab,kind,amount):
    yard.send(lab,"give QdCity minecraft:"+kind+" "+str(amount),"Gave")
    time.sleep(.25)


def amount(lab,kind):
    line=yard.send(lab,"clear QdCity minecraft:"+kind+" 0","Found|No items")
    return 0 if "No items" in line else int(re.search("Found ([0-9]+)",line)[1])


def ask(v,who,line="今天有什么委托",title="街坊手帖"):
    time.sleep(1.7)
    v.peer.say(who+"，"+line)
    page=v.page(title)
    print("PASS natural",who,title,flush=True)
    return page


def here(lab,p,x):
    travel(lab,p.name,(x,dict((x,y) for _,x,y,_ in t.TOWNS)[x],18))
    t._settled(lab,x,False)


def greet(lab,p,v,body,name,label,line):
    # A click must reach the original body exactly once, and leave the world in view.
    v.window.click(p,body,False)
    p.wait("〔"+label+"〕")
    time.sleep(.25)
    assert v.pages.empty(), "a greeting opened a counter"
    before=t.stats(lab)["private"]
    p.say(name+"，"+line)
    p.wait(name+"　")
    t.until(lab,lambda s:s["private"]==before+1,"private reply from "+name,10)
    assert v.pages.empty(), "a casual remark opened a task page"
    print("PASS right click and private conversation",name,flush=True)


def walk(lab,p,v,art=False):
    lab.send("weather clear")
    lab.send("time set 1000")
    artificial(lab)
    travel(lab,p.name,(-44,75,-14))
    time.sleep(1.6)
    yard.require_count(lab,"@e[tag=qd_desk_alia]",1)
    body=t._single(lab,"qd_desk_alia")
    v.check_face(body,"alia",art)
    greet(lab,p,v,body,"阿莉娅","公会柜台","公会门口的樱花真好看")
    page=ask(v,"阿莉娅","我想看看公会柜台","冒险者公会")
    assert ("qideng:stations" in str(page["body"]))==art
    press(v,page,"灯河晨报")
    paper=v.page("每日五时换刊")
    assert "前哨" in str(paper)
    travel(lab,p.name,(-37,75,-17))
    board=use(v,(-36,75,-18),"公会交易板")
    c=town(lab)
    assert len(c["offers"])==88 and len(c["reserves"])==40
    print("PASS 40 professions and 8 public orders",flush=True)
    travel(lab,p.name,(-52,75,-12))
    time.sleep(.65)
    stand=t._single(lab,"qd_issue_read")
    v.window.click(p,stand,False)
    paper=v.page("每日五时换刊")
    assert "前哨" in str(paper)
    travel(lab,p.name,(-37,75,-17))
    board=use(v,(-36,75,-18),"公会交易板")
    print("PASS physical newsstand current issue",flush=True)
    give(lab,"torch",8)
    press(v,board,"火把×8")
    quote=v.page("当面核对")
    press(v,quote,"确认交付")
    result=v.page("交易回执")
    press(v,quote,"确认交付")
    time.sleep(.6)
    assert v.pages.empty() and amount(lab,"torch")==0
    u=saved(lab)[0]
    assert u["pocket"]["EMERALD"]==2 and u["deliveries"]==1 and town(lab)["stocks"]["TORCH"]==8
    print("PASS hall sign, real torch handover and no duplicate callback",flush=True)
    here(lab,p,112)
    visit(lab,"r10")
    give(lab,"wheat",12)
    page=ask(v,"阿禾")
    press(v,page,"交付 小麦")
    stale=v.page("确认交付")
    travel(lab,p.name,(112,78,41))
    press(v,stale,"确认交付")
    p.wait("请当面找")
    paused=v.page("当面再核价")
    assert "确认交付" not in str(paused["actions"]) and "带我认路" in str(paused)
    assert amount(lab,"wheat")==12 and saved(lab)[0]["deliveries"]==1
    visit(lab,"r10")
    press(v,paused,"当面再核价")
    reopened=v.page("确认交付")
    assert amount(lab,"wheat")==12 and saved(lab)[0]["deliveries"]==1
    press(v,stale,"确认交付")
    time.sleep(.4)
    assert v.pages.empty() and amount(lab,"wheat")==12
    print("PASS fresh quote only after return, old choice ignored",flush=True)
    press(v,reopened,"确认交付")
    result=v.page("交易回执")
    c=town(lab)
    earned=c["offers"]["take:r10"]["coins"]
    cost=c["offers"]["sale:r10"]["coins"]
    assert amount(lab,"wheat")==0 and c["reserves"]["r10"]==8 and c["made"]["r10"]==1
    assert saved(lab)[0]["pocket"]["EMERALD"]==2+earned
    visit(lab,"r10")
    press(v,result,"再看一眼")
    press(v,v.page("街坊手帖"),"购买 面包")
    press(v,v.page("确认购买"),"确认购买")
    press(v,v.page("交易回执"),"领取到背包")
    p.wait("已领取 面包")
    assert amount(lab,"bread")==4 and town(lab)["reserves"]["r10"]==4
    u=saved(lab)[0]
    assert u["pocket"].get("EMERALD",0)==2+earned-cost and u["deliveries"]==2 and u["esteem"]["r10"]==2
    print("PASS stale quote refused, baker bought 12 wheat, made 4 bread, sold and delivered 4",flush=True)
    travel(lab,p.name,(-40,91,-66))
    time.sleep(1.45)
    yard.require_count(lab,"@e[tag=qd_desk_qiyue]",1)
    body=t._single(lab,"qd_desk_qiyue")
    v.check_face(body,"qiyue",art)
    greet(lab,p,v,body,"祁岳","试炼集合","我回来了")
    page=ask(v,"祁岳","我想参加试炼","集合")
    assert ("qideng:stations" in str(page["body"]))==art
    v.window.click(p,body,True)
    v.page("集合")
    p._send(0x2B,b"\x00")
    print("PASS explicit request and sneaking shortcut",flush=True)
    travel(lab,p.name,(-44,75,-14))
    time.sleep(1.6)
    yard.require_count(lab,"@e[tag=qd_desk_alia]",1)
    print("PASS two named staff on duty, no duplicate body",flush=True)


def main():
    art="--art" in sys.argv
    if art:sys.argv.remove("--art")
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            v.pack(art)
            walk(lab,p,v,art)
            depart(lab,p,0)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
