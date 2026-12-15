"""End-to-end route isolation and stale dialog checks on an empty loopback world."""
import time

import village as t
from correspondence import press, compose, depart
from natural import watch
from village import yard

BLOCKED=("QdNoEscalation","QdNoCommand","QdNoReplay","QdOldLogin","QdNoNews")
LOCAL="QdAtQuay"
FAR="QdAcrossTowns"
GLOBAL="QdTownCrier"


def channel(view, name):
    time.sleep(.4)
    view.peer.command("menu")
    press(view, view.page("行旅手册"), "聊天")
    press(view, view.page("聊天"), name)
    return view.page("发送到"+name)


def run(lab):
    p, view=t.enter(lab)
    q, _=t.enter(lab,"QdOther",2)
    checks=watch(q,(*BLOCKED,LOCAL,FAR,GLOBAL))
    t._move(lab,"0.5 71 7.5 0 -70")
    yard.send(lab,"tp QdOther 1.5 71 7.5 0 0","Teleported QdOther")
    press(view,channel(view,"附近"),"发送到附近","！"+BLOCKED[0])
    p.wait("明确选择全服")
    press(view,channel(view,"附近"),"发送到附近","/msg QdOther "+BLOCKED[1])
    p.wait("普通消息")
    page=channel(view,"附近")
    press(view,page,"发送到附近",LOCAL)
    q.wait(LOCAL)
    press(view,page,"发送到附近",BLOCKED[2])
    yard.send(lab,"tp QdOther -111.5 85 0.5","Teleported QdOther")
    press(view,channel(view,"附近"),"发送到附近",FAR)
    p.wait("附近 48 格内没有其他玩家收听")
    press(view,channel(view,"全服"),"发送到全服",GLOBAL)
    q.wait(GLOBAL)
    press(view,channel(view,"全服"),"发送到全服",BLOCKED[4])
    p.wait("喊话冷却中")
    assert checks[LOCAL]==checks[GLOBAL]==1 and not checks[FAR] and not any(checks[s] for s in BLOCKED)
    print("PASS local vs remote, explicit global, cooldown, command/prefix rejection and single-use dialog",flush=True)
    identity=q.uuid
    old=compose(view)
    depart(lab,q,1)
    q,_=t.enter(lab,"QdOther",2,again=True)
    assert q.uuid==identity
    fresh=watch(q, (BLOCKED[3],LOCAL))
    press(view,old,"只发给 QdOther",BLOCKED[3])
    p.wait("对方暂时无法接收私信")
    press(view,compose(view),"只发给 QdOther",LOCAL)
    q.wait(LOCAL)
    assert LOCAL in str(view.page("只发给 QdOther")["body"])
    assert not fresh[BLOCKED[3]] and fresh[LOCAL]==1
    print("PASS same UUID, new login rejects old draft, fresh card delivers",flush=True)
    depart(lab,q,1)
    # Rejoin with the stock Commands Only preference in client information.
    q=yard.base.Citizen(lab,"QdOther")
    send=q._send
    def commands_only(packet_id,payload=b""):
        if q.phase=="configuration" and packet_id==0:
            assert payload==t._string("en_us")+bytes([3,0,1,127,1,0,0,0])
            payload=t._string("en_us")+bytes([3,1,1,127,1,0,0,0])
        send(packet_id,payload)
    q._send=commands_only
    q.start()
    q.wait("首次 /register")
    q.login()
    q.wait("验证通过",20)
    q.wait("栖灯手册")
    from correspondence import detail
    press(view,detail(view,"QdOther"),"私聊")
    p.wait("对方暂时无法接收私信")
    assert view.pages.empty()
    print("PASS Commands Only preference respected",flush=True)
    depart(lab,q,1)
    yard.detach(lab,p)


def main():
    lab, udp=t.prepare(yard.base.options())
    print("CHANNELS LAB",lab.home.name,flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            run(lab)
        t.clean(lab,extra_private=BLOCKED)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
