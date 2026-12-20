"""Named guide and first greeting. Synthetic ordinary players on a new loopback Lab only."""
from collections import deque
import json
import math
import re
import struct
import time

import village as t

GUIDE = t._string("qideng:guide")


class Watch:
    def __init__(self, p):
        self.p = p
        self.events = deque(maxlen=192)
        self.links = deque(maxlen=8)
        self.dust = deque(maxlen=512)
        self.original = p._receive
        p._receive = self.observe
        p._guard()
        p._send(0x16, t._string("minecraft:register") + b"qideng:guide")

    def observe(self, ident, buf):
        if self.p.phase == "play":
            wire = buf.getvalue()[buf.tell():]
            if ident == 0x18 and wire.startswith(GUIDE):
                assert len(wire) < 2100
                self.events.append(json.loads(wire[len(GUIDE):]))
            if ident == 0x7c and b"/qidengcommons:menu unpin " in wire:
                m = re.search(rb"/(qidengcommons:menu unpin [a-z0-9]{2,8} [0-9a-f-]{12})",wire)
                if m:
                    self.links.append(m[1].decode("ascii"))
            if ident == 0x30 and 60 <= len(wire) < 82 and any(bytes.fromhex(color) in wire[:12] for color in ("ffba4e", "6ff3d7", "fff3ad")):
                self.dust.append((ident, struct.unpack_from(">ddd", wire, 11+(wire[0]>>7))))
        return self.original(ident, buf)

    def wait(self, check, seconds=12):
        start = time.monotonic()
        while time.monotonic() - start < seconds:
            self.p.check()
            while self.events:
                frame = self.events.popleft()
                assert frame.get("schema") == 1
                if frame["active"]:
                    assert frame["ttlTicks"] == 26 and len(frame["next"]) <= 8
                    assert set(frame) <= {"schema","active","title","role","world","target","next","ttlTicks","kind"}
                    assert all(len(row)==3 and all(math.isfinite(n) for n in row) for row in frame["next"])
                if check(frame):
                    return frame
                last = frame
            time.sleep(.08)
        raise TimeoutError(("guide packet missing", locals().get("last"), len(self.dust)))

    def reset(self):
        self.events.clear()
        self.dust.clear()


def setup(lab):
    lab.send("weather clear")
    lab.send("time set 1000")
    p, v = t.enter(lab)
    main = Watch(p)
    v.pack(False)
    t._move(lab, ".5 71 .5 0 25")
    first = main.wait(lambda f: f.get("kind")=="resident" and f["next"], 35)
    assert first["role"] in ("r01","r02","r03","r04")
    print("PASS first meeting", first, "dust", list(main.dust)[:2], flush=True)
    q, u = t.enter(lab,"QdOther",2)
    other = Watch(q)
    u.pack(False)
    t.yard.send(lab,"tp QdOther .5 71 1.5","Teleported QdOther")
    other.wait(lambda f:f.get("kind")=="resident")
    return p, v, main, q, u, other


def guide(lab, p, v, main, q, u, other):
    t._move(lab,"-3.5 71 7.5 -90 18")
    main.reset()
    other.reset()
    p.say("请问，木槿在哪里？")
    p.wait("结束指引")
    first=main.wait(lambda f:f.get("title")=="找木槿" and f.get("kind")=="resident" and len(f["next"])>=5)
    assert first["target"][0]>=2 and first["target"][1]==71
    points=[(round(x,2),round(y-.16,2),round(z,2)) for _,(x,y,z) in list(main.dust)]
    assert any(tuple(step) in points for step in first["next"]), "no matching on-foot particle"
    print("PASS route", first, "dust", list(main.dust)[:2], flush=True)
    assert not any(f.get("title")=="找木槿" for f in list(other.events))
    t.yard.send(lab,"fill 0 71 4 0 73 11 minecraft:stone","Successfully filled|blocks filled|Filled|blocks changed")
    main.reset()
    bent=main.wait(lambda f:f.get("title")=="找木槿" and any(x==.5 and (z<4 or z>11) for x,y,z in f["next"]))
    assert all(x!=.5 or z<4 or z>11 for x,y,z in bent["next"])
    print("PASS blocked road", bent["next"],flush=True)
    t.yard.send(lab,"fill 0 71 4 0 73 11 air","Successfully filled|blocks filled|Filled|blocks changed")
    lab.send("time set night")
    moved=main.wait(lambda f:f.get("role")=="r01" and f["target"]!=bent["target"],25)
    print("PASS moved",moved["target"],flush=True)
    t._position(lab,13)
    lab.send("time set 1000")
    t._position(lab,5)
    t._move(lab,"3.5 71 6.5 -135 5")
    body=t._single(lab,"qd_resident_r01")
    time.sleep(.7)
    main.reset()
    v.window.click(p,body,False)
    p.wait("问候街坊")
    v.page("木槿")  # The actual right-click reply and its conversation are shown first.
    main.wait(lambda f: not f["active"])
    time.sleep(.5)
    print("PASS one real greeting",flush=True)
    assert all(f.get("title")!="找木槿" for f in list(other.events))
    assert not any(not f["active"] for f in list(other.events))
    print(t.yard.send(lab,"commonscheck","COMMONS ready=true"),flush=True)


def stops(lab,p,v,main,q,u,other):
    time.sleep(.45)
    p.command("menu garden guide")
    report=v.page("七步入门")
    assert "木槿" in str(report["body"]) and "已学" in str(report["body"])
    p.say("带我去找林汐")
    p.wait("登上浮空岛")
    time.sleep(.3)
    original=main.links[-1]
    assert original.startswith("qidengcommons:menu unpin linxi ")
    p.command(original)
    p.wait("已结束指引")
    time.sleep(.5)
    p.say("木槿在哪")
    p.wait("结束指引")
    main.wait(lambda f:f.get("title")=="找木槿")
    old=main.links[-1]
    time.sleep(.6)
    p.say("找木槿")
    p.wait("结束指引")
    time.sleep(.4)
    current=main.links[-1]
    assert old!=current and old.startswith("qidengcommons:menu unpin r01 ")
    main.reset()
    p.command(old)
    time.sleep(.55)
    main.wait(lambda f:f.get("title")=="找木槿")
    main.reset()
    p.command(current)
    main.wait(lambda f:not f["active"])
    assert all(not f.get("role") or f.get("title")!="找木槿" for f in list(other.events))
    print("PASS crossing cancel, stale stop cannot cancel a new visit, first friend shown",flush=True)


def reconnect(lab,party):
    p,_,_,q,_,_=party
    for peer in (q,p):
        peer.close()
        lab.wait(peer.name+" left the game",20)
        lab.peers.remove(peer)
        t.yard.send(lab,"save-all flush","Saved the game",35)
    p,v=t.enter(lab,again=True)
    main=Watch(p)
    time.sleep(4)
    p.command("menu garden guide")
    report=v.page("七步入门")
    assert "木槿" in str(report["body"]) and "已经认识" in str(report["body"])
    assert not any(f.get("kind")=="resident" for f in list(main.events))
    t.yard.detach(lab,p)
    print("PASS greeting and name on rejoin, no tour replay",flush=True)


def crossing(lab,p,v,main,q,u,other):
    from island import sky
    with sky._observe(lab,p) as (wire,_):
        wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
        main.reset()
        p.say("带我去找林汐")
        p.wait("登上浮空岛")
        time.sleep(.8)
        assert wire.world==sky.HOME and not any(f.get("role")=="linxi" for f in list(main.events))
        wire.arrive(lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
        island=main.wait(lambda f:f.get("role")=="linxi",18)
        assert island["world"]==sky.SKY
        p.say("码头药师在哪呀")
        p.wait("回云津里")
        time.sleep(.9)
        assert wire.world==sky.SKY
        main.reset()
        wire.arrive(lab,"sky back",sky.HOME,sky.DEPARTURE)
        back=main.wait(lambda f:f.get("role")=="r01" and f["kind"]=="resident",20)
        assert back["world"]==sky.HOME and "木槿" in back["title"]
        assert not any(f.get("world")==sky.SKY for f in list(other.events))
        print("PASS name and job, player-chosen world changes, public areas only", island["kind"],back["kind"],flush=True)
    t.yard.send(lab,"gamemode spectator QdCity","Spectator Mode|spectator mode")
    main.wait(lambda f:not f["active"])
    time.sleep(1.3)
    assert not any(f.get("active") for f in list(main.events))
    t.yard.send(lab,"gamemode survival QdCity","Survival Mode|survival mode")
    print("PASS private guide removed on spectator",flush=True)


def main():
    args=t.yard.base.options()
    lab,_=t.prepare(args)
    print("GUIDE LAB",lab.home.name,flush=True)
    with lab.run():
        party=setup(lab)
        guide(lab,*party)
        stops(lab,*party)
        crossing(lab,*party)
        reconnect(lab,party)
    t.clean(lab,("请问，木槿在哪里","带我去找林汐","码头药师在哪呀"))
    t.yard.base.assert_clean(lab)


if __name__=="__main__":
    if not __debug__:
        raise RuntimeError("Tests require assertions enabled")
    main()
