"""Conversation before quests. Disposable server, verified protocol-777 visitor only."""
import time
import village as t
from village import yard


def visit(lab, gaze):
    angle="180 0" if gaze else "0 -60"
    yard.send(lab,"execute at @e[tag=qd_resident_r01,limit=1] run tp QdCity ~ ~ ~1.3 "+angle,
              "Teleported QdCity")
    time.sleep(.38)


def run(lab):
    p,v=t.enter(lab)
    lab.send("weather clear")
    lab.send("time set 2000")
    t._move(lab,"4.5 71 7.5 180 0")
    t._settled(lab,0,False)
    body=t._single(lab,"qd_resident_r01")
    v.check_face(body,"r01",False)
    yard.send(lab,"execute if entity @e[tag=qd_resident_r01,nbt={Silent:1b}]","Test passed")
    # Synthesise a normal wild villager away from the test. It must not inherit the policy.
    yard.send(lab,"summon villager 8 73 16 {Tags:[\"qd_test_wild\"]}","Summoned")
    yard.send(lab,"execute as @e[tag=qd_test_wild] unless entity @s[nbt={Silent:1b}] run say QdWildSound","QdWildSound")
    print("PASS registered actor silent, ordinary villager unchanged",flush=True)
    visit(lab,False)
    p.say("能听见我吗")
    p.wait("听得见，这回很清楚",10)
    assert v.pages.empty()
    print("PASS off-axis question, no click and no forced menu",flush=True)
    time.sleep(1.75)
    visit(lab,True)
    v.window.click(p,body,False)
    start=v.page("木槿 · 码头药师")
    assert len(start["actions"])==4 and "手柄" not in str(start["actions"])
    v.talk(start,"你叫什么名字")
    p.wait("我叫木槿",8)
    reply=v.page("木槿 · 码头药师")
    assert "我叫木槿" in str(reply["body"])
    time.sleep(1.8)
    v.choose(reply,"最近在忙什么")
    p.wait("我正打算",8)
    follow=v.page("木槿 · 码头药师")
    assert "我正打算" in str(follow["body"])
    v.choose(follow,"告别")
    time.sleep(.6)
    assert v.pages.empty()
    print("PASS reply in same dialogue, one follow-up and goodbye",flush=True)
    yard.detach(lab,p)


if __name__=="__main__":
    lab,udp=t.prepare(yard.base.options(),False)
    try:
        with lab.run():
            run(lab)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)
