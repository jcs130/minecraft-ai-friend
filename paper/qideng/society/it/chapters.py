"""Exercise every chapter through ordinary GUI callbacks, not a console mutation of story records."""
import sys
import time
import village as t
from village import yard
from island import sky
from correspondence import press, depart


# id, witness, title, actor, witness, choice, remembered detail
STORIES=(
    ("r01","r02","渡口的薄荷结","木槿","闻潮","是那位船娘","短短的线头"),
    ("r02","r01","月初晾票人","闻潮","木槿","莫非是你","票上的香气"),
    ("r05","r06","雾里的第三天","归帆","素织","听听水声","涨潮的声音"),
    ("r09","r10","空着的那一格","竹声","阿禾","缺一声","空缺也有了颜色"),
    ("mia","suli","委托簿的茶渍","米娅","苏璃","是谁写的","苏璃的笔迹"),
    ("suli","mia","过桥前的热茶","苏璃","米娅","是你的手心","递茶的手"),
)


if "--alternate" in sys.argv:
    sys.argv.remove("--alternate")
    other = (
        ("先闻一闻","河岸的新叶"), ("像一片","回程的叶印"),
        ("布条也许","找到了风向"), ("有没有留口信","师姐的口信"),
        ("先收起来","旧委托簿"), ("刚出炉","篮子的秘密"),
    )
    STORIES=tuple(row[:5]+choice for row,choice in zip(STORIES,other,strict=True))


def monitor(view):
    original=view.peer._receive
    counts={"!":0,"?":0}
    def observe(ident,buf):
        if view.peer.phase=="play" and ident==0x65:
            raw=buf.getvalue()[buf.tell():]
            for label in counts:
                if (" "+label+" ").encode() in raw:
                    counts[label]+=1
        return original(ident,buf)
    view.peer._receive=observe
    return counts


def flip(v, who, expected):
    time.sleep(.4)
    v.peer.command("folk stories "+who)
    return v.page(expected)


def visit(lab,who,wire=None):
    if who in ("mia","suli"):
        if who=="mia":sky._warp(lab,wire,14,"米娅",(9.5,97.,29.5))
        else:sky._warp(lab,wire,13,"苏璃",(-9.5,97.,29.5))
    else:
        selector="@e[tag=qd_resident_"+who+",limit=1]"
        yard.send(lab,f"execute at {selector} run tp QdCity ~ ~ ~2 facing entity {selector} eyes","Teleported QdCity")
    time.sleep(.75)


def read(lab,v,item,observer=None,counters=None,wire=None):
    lead,who,title,owner,witness,choice,recall=item
    visit(lab,lead,wire)
    if observer is not None:
        v.peer._send(0x29,b"\x07"+bytes(9)+b"\x03")
        page=v.page(title)
    else:
        page=flip(v,lead,title)
    assert "听下去" in str(page["actions"])
    press(v,page,"听下去")
    forks=v.page(title)
    assert len(forks["actions"])==4
    press(v,forks,choice)
    response=v.page("答应去找"+witness)
    if observer is not None:
        t._move(lab,"0.5 71 48.5")
        press(v,response,"答应去找")
        v.peer.wait("让你们能相互看见")
        visit(lab,lead,wire)
        press(v,flip(v,lead,title),"听下去")
        press(v,v.page(title),choice)
        response=v.page("答应去找"+witness)
    press(v,response,"答应去找")
    guide=v.page("我到身边了")
    assert witness in str(guide["body"])
    press(v,response,"答应去找")
    time.sleep(.6)
    assert v.pages.empty()
    if observer is not None:
        assert "听下去" in str(flip(observer,lead,title)["actions"])
        own,other=counters
        assert own["?"] and not other["?"], ("personal objective",own,other)
        print("PASS empty-hand swap, distant commitment rejected, private ? marker and independent progress",flush=True)
    from guide import Bars, ADD
    bars=Bars(v.peer,(title,"附近找"+witness))
    try:
        press(v,guide,"打开任务指引")
        way=v.page("继续故事")
        assert witness in str(way["body"]) and title in str(way["title"])
        press(v,way,"开始追踪")
        key=bars.wait(ADD,witness)
    finally:
        v.peer._receive=bars.receive
    visit(lab,who,wire)
    testimony=flip(v,who,"回去告诉"+owner)
    press(v,testimony,"回去告诉")
    v.page("带着线索")
    visit(lab,lead,wire)
    answer=flip(v,lead,"一起去看看")
    press(v,answer,"一起去看看")
    ending=v.page("回看这一程")
    press(v,ending,"回看这一程")
    memory=v.page(recall)
    assert choice in str(memory["body"])
    press(v,memory,"再看证词")
    replay=v.page("回到手记")
    assert witness in str(replay["body"])
    press(v,replay,"下一幕")
    assert owner in str(v.page("回到手记")["body"])
    print("PASS chapter",lead,"witness",who,"choice retained and finale reached",flush=True)


def run(lab):
    p,v=t.enter(lab)
    q,w=t.enter(lab,"QdOther",2)
    lab.send("weather clear")
    lab.send("time set 2000")
    t._move(lab,"0.5 71 19.5")
    t._settled(lab,0,False)
    own,other=monitor(v),monitor(w)
    for name in ("QdCity","QdOther"):
        for hand in ("mainhand","offhand"):
            lab.send(f"item replace entity {name} weapon.{hand} with minecraft:air")
    yard.send(lab,"tp QdOther 0.5 71 7.5","Teleported QdOther")
    press(w,flip(w,"","隐藏任务标记"),"隐藏任务标记")
    w.page("显示任务标记")
    press(v,flip(v,"","隐藏任务标记"),"隐藏任务标记")
    press(v,v.page("显示任务标记"),"显示任务标记")
    assert not own["!"] and not other["!"]
    press(v,v.page("隐藏任务标记"),"显示新故事")
    v.page("只标进行中")
    read(lab,v,STORIES[0],w,(own,other))
    assert own["!"],own
    depart(lab,q,1)
    read(lab,v,STORIES[1])
    for idx,x,y in ((2,-112,85),(3,112,78)):
        lab.send("time set 2000")
        t._move(lab,f"{x+.5} {y} 18.5")
        t._settled(lab,x,False)
        read(lab,v,STORIES[idx])
    with sky._observe(lab,p) as (wire,_):
        wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
        wire.arrive(lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
        for item in STORIES[4:]: read(lab,v,item,wire=wire)
        wire.arrive(lab,"sky back",sky.HOME,sky.DEPARTURE)
    yard.detach(lab,p)


def main():
    lab,udp=t.prepare(yard.base.options())
    print("CHAPTERS LAB",lab.home.name,flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            run(lab)
        with lab.run():
            p,v=t.enter(lab,again=True)
            for lead,_,_,_,_,_,recall in STORIES:
                memory=flip(v,lead,"回看这一程")
                press(v,memory,"回看这一程")
                v.page(recall)
            from letters import add
            sheet=add(v,"r01","木槿")
            assert STORIES[0][-1] in str(sheet["body"])
            press(v,sheet,"写给 木槿","还记得我吗？")
            history=v.page('写给 木槿')
            assert str(history["body"]).count(STORIES[0][-1])>=2
            print("PASS personal choice recalled in letters after restart",flush=True)
            print("PASS all six personal routes survive full Paper restart",flush=True)
            yard.detach(lab,p)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
