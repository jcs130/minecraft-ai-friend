"""Ordinary 777 dialogs, consent and two independent visitors. No HTTP model or real accounts."""
from contextlib import closing
import sqlite3
import time

import village as t
from correspondence import press, depart
from natural import watch
from village import yard

SECRET='QdBluePaper'
BUDDY='青穗'
LEAK=(SECRET,'地图上空着的角','风里的薄荷','叶缘像小锯齿','木槿来信','归帆来信','青穗来信')


def letter(view, who, title):
    time.sleep(.35)
    view.peer.command('menu connect '+who)
    return view.page(title)


def state(lab, p, actor, check, timeout=5):
    end=time.monotonic()+timeout
    path=lab.home / 'plugins/QidengCommons/penbook.sqlite'
    while time.monotonic()<end:
        with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
            assert db.execute('pragma quick_check').fetchone()==('ok',)
            row=db.execute('select step,trips,silent from links where owner=? and actor=?',
                           (str(p.uuid),actor)).fetchone()
        if row==check: return
        time.sleep(.15)
    raise AssertionError((actor,check,row))


def add(view, who, name):
    card=letter(view,who,name)
    press(view,card,'加为好友')
    view.peer.wait('你和'+name+'已成为好友')
    return view.page('写给 '+name)


def run(lab):
    p,view=t.enter(lab)
    other,observer=t.enter(lab,'QdOther',2)
    seen=watch(other,LEAK)
    t._move(lab,'0.5 71 24.5 0 0')
    lab.send('weather clear')
    lab.send('time set 2000')
    first=add(view,'r01','木槿')
    state(lab,p,'r01',('NONE',0,0))
    press(view,first,'写给 木槿','我喜欢蓝色，'+SECRET)
    history=view.page('写给 木槿')
    assert SECRET in str(history['body']) and '蓝色' in str(history['body'])
    press(view,history,'刷新','留下这段草稿')
    history=view.page('写给 木槿')
    assert '留下这段草稿' in str(history['inputs'])
    press(view,history,'好友管理')
    manage=view.page('好友名片')
    press(view,manage,'静音这位好友')
    history=view.page('写给 木槿')
    state(lab,p,'r01',('NONE',0,1))
    press(view,history,'更多')
    press(view,view.page('会话设置'),'全部免打扰')
    view.page('聊天')
    state(lab,p,'@quiet',('NONE',0,1))
    assert '加为好友' in str(letter(observer,'r01','木槿')['actions'])
    print('PASS two separate resident identities per visitor, own transcript, draft, personal mute and blanket quiet',flush=True)
    # The game may not assume ownership of an uninvited buddy.
    p.command('partner on')
    p.wait('已抵达，右键查看伙伴手册',15)
    p.command('partner name '+BUDDY)
    time.sleep(1.3)
    buddy=add(view,'buddy',BUDDY)
    old=buddy
    p.command('partner off')
    p.wait('已暂停伙伴随行')
    press(view,old,'写给 '+BUDDY,'我们一起走吧')
    p.wait('联系人或同行状态已变化')
    assert view.pages.empty()
    p.command('partner on')
    p.wait('已抵达，右键查看伙伴手册',15)
    buddy=letter(view,'buddy','写给 '+BUDDY)
    press(view,buddy,'快捷回复')
    press(view,view.page('快捷回复'),'还记得我吗')
    assert '同行' in str(view.page('写给 '+BUDDY)['body'])
    other.command('menu connect buddy')
    other.wait('没有找到这位联系人')
    print('PASS real personal partner, revoked screen after pause, new lease and quick reply without typing',flush=True)
    # Witness a real proximity transition. Invitation must not complete at the station.
    time.sleep(1.1)
    history=letter(view,'r01','写给 木槿')
    press(view,history,'写给 木槿','有任务吗？')
    invite=view.page('风里的薄荷')
    state(lab,p,'r01',('INVITED',0,1))
    press(view,invite,'接受同行')
    p.wait('约好了')
    state(lab,p,'r01',('JOURNEY',0,1))
    press(view,invite,'接受同行')
    time.sleep(1.3)
    state(lab,p,'r01',('JOURNEY',0,1))
    t._move(lab,'0.5 71 -2.5')
    state(lab,p,'r01',('MEET',0,1))
    time.sleep(1.2)
    state(lab,p,'r01',('MEET',0,1))
    t._move(lab,'4.5 71 7.5 facing entity @e[tag=qd_resident_r01,limit=1] eyes')
    p.wait('同行完成',16)
    state(lab,p,'r01',('NONE',1,1))
    assert not any(seen.values()),'recipient leaked'
    print('PASS manual request while quiet, invitation replay denied, actual station then mutual vision, one completion',flush=True)
    depart(lab,other,1)
    yard.detach(lab,p)


def restored(lab):
    p,view=t.enter(lab,again=True)
    state(lab,p,'r01',('NONE',1,1))
    state(lab,p,'@quiet',('NONE',0,1))
    card=letter(view,'r01','写给 木槿')
    assert SECRET not in str(card)
    press(view,card,'好友管理')
    press(view,view.page('好友名片'),'移除好友')
    state(lab,p,'r01',('NONE',1,1))
    press(view,view.page('移除好友'),'确认移除')
    view.page('聊天')
    state(lab,p,'r01',None)
    assert SECRET.encode() not in (lab.home/'plugins/QidengCommons/penbook.sqlite').read_bytes()
    print('PASS restart consent, itinerary and mute persisted, transcript gone, two-step removal',flush=True)
    yard.detach(lab,p)


def main():
    lab,udp=t.prepare(yard.base.options())
    print('LETTERS LAB',lab.home.name,flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            run(lab)
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            restored(lab)
        t.clean(lab,extra_private=(SECRET,))
    finally:
        yard.base.assert_clean(lab)


if __name__=='__main__':
    main()
