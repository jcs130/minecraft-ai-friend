"""Personal journey markers. Two ordinary players in a fresh loopback Paper 26.3 lab."""
import math
import queue
import time

import village as t
from island import sky
from village import yard


CHERRY = "杉岚宿驿站"
GUILD = "米娅公会"
ADD, REMOVE, PROGRESS, NAME = range(4)


class Bars:
    """Protocol 777 ClientboundBossEvent only. Never collect chat or authentication packets."""
    def __init__(self, peer, titles=(CHERRY,GUILD)):
        self.peer = peer
        self.titles = titles
        self.events = queue.Queue()
        self.keys = set()
        self.receive = peer._receive
        peer._receive = self.observe

    def observe(self, ident, buf):
        if self.peer.phase == "play" and ident == 0x09:
            packet = buf.getvalue()[buf.tell():]
            key, op = packet[:16], packet[16]
            if op in (ADD, NAME) and any(title.encode() in packet[17:] for title in self.titles):
                self.keys.add(key)
            if key in self.keys:
                self.events.put((key, op, packet[17:]))
        return self.receive(ident, buf)

    def wait(self, op, *markers, key=None, seconds=10):
        until = time.monotonic() + seconds
        seen = []
        while time.monotonic() < until:
            self.peer.check()
            try:
                uid, kind, body = self.events.get(timeout=.15)
            except queue.Empty:
                continue
            seen.append(kind)
            if kind == op and (key is None or uid == key) and all(m.encode() in body for m in markers):
                return uid
        raise AssertionError(("missing journey bar event", op, markers, seen))


def menu(view):
    time.sleep(.5)
    view.peer.command("menu journey")
    return view.page("任务指引")


def follow(view, title, other):
    index = menu(view)
    assert other not in str(index["actions"]), "cross-world route"
    view.choose(index, title)
    page = view.page(title)
    view.choose(page, "开始追踪")


def walk(lab, peer, view, bars):
    t._move(lab, "0.5 71 0.5 0 0")
    yard.send(lab, "tp QdOther 1.5 71 0.5", "Teleported QdOther")
    follow(view, CHERRY, GUILD)
    key = bars.wait(ADD, CHERRY, "右侧", "113 格")
    assert math.dist(peer.pose[:3], (.5, 71., .5)) < .1, "tracking moved the visitor"
    # Scripted travel only in the synthetic lab. Position and facing change simultaneously.
    t._move(lab, "0.5 71 22.5 90 0")
    bars.wait(NAME, CHERRY, "正前方", "115 格", key=key)
    t._move(lab, "-111.5 85 0.5 0 0")
    bars.wait(NAME, "抵达"+CHERRY, key=key)
    bars.wait(PROGRESS, key=key)
    bars.wait(REMOVE, key=key, seconds=14)
    print("PASS single private HUD, 113 right -> 115 ahead, arrival, progress, automatic removal", flush=True)

    t._move(lab, "0.5 71 0.5 0 0")
    follow(view, CHERRY, GUILD)
    other = bars.wait(ADD, CHERRY)
    assert key != other
    view.choose(menu(view), "停止追踪")
    bars.wait(REMOVE, key=other)
    print("PASS fresh marker ID, manual stop", flush=True)


def entry_points(lab, peer, view):
    t._move(lab, "3.5 71 -0.5")
    time.sleep(1.2)
    guide = t._single(lab, "qd_guide", ",x=0,y=71,z=0,distance=..40")
    view.window.click(peer, guide, False)
    home = view.page("行旅手册")
    assert "好友簿" in str(home["actions"]) and "聊天" in str(home["actions"])
    view.choose(home,"任务指引")
    view.choose(view.page("任务指引"),"南桥夜航簿")
    end = time.monotonic() + 8
    while view.window.menu is None and time.monotonic() < end:
        time.sleep(.1)
    assert view.window.menu is not None
    peer._send(0x13,t._varint(view.window.menu))
    time.sleep(.5)
    peer.command("folk r05")
    view.choose(view.page("归帆"),"任务介绍")
    view.choose(view.page("桥边的蓝"),"任务指引")
    view.choose(view.page(CHERRY),"合卷")
    print("PASS guide NPC opens handbook, lamp book menu and Gui Fan's quest links its landmark",flush=True)


def spectator(lab, view, bars):
    follow(view, CHERRY, GUILD)
    key = bars.wait(ADD, CHERRY)
    lab.send("gamemode spectator QdCity")
    sky._require(lab, "if entity @a[name=QdCity,gamemode=spectator]")
    bars.wait(REMOVE, key=key)
    lab.send("gamemode survival QdCity")
    sky._require(lab, "if entity @a[name=QdCity,gamemode=survival]")
    print("PASS spectator mode ended the active marker", flush=True)


def cross(lab, peer, view, bars):
    with sky._observe(lab, peer) as (wire, _):
        wire.arrive(lab, None, sky.HOME, sky.DEPARTURE)
        follow(view, CHERRY, GUILD)
        ground = bars.wait(ADD, CHERRY)
        wire.arrive(lab, "sky", sky.SKY, sky.BRIDGE, yaw=180)
        bars.wait(REMOVE, key=ground)
        follow(view, GUILD, CHERRY)
        # The public guild landmark is (9.5, 97, 29.5), not the current position of a visitor.
        island = bars.wait(ADD, GUILD, "正前方", "76 格")
        assert island != ground
        wire.arrive(lab, "sky back", sky.HOME, sky.DEPARTURE)
        bars.wait(REMOVE, key=island)
    print("PASS dimension-specific routes, guild landmark, cleanup on both crossings", flush=True)


def main():
    args = yard.base.options()
    lab, udp = t.prepare(args)
    print("GUIDE LAB", lab.home.name, flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            p, view = t.enter(lab)
            q, _ = t.enter(lab, "QdOther", 2)
            try:
                bars, observer = Bars(p), Bars(q)
                entry_points(lab, p, view)
                walk(lab, p, view, bars)
                spectator(lab, view, bars)
                cross(lab, p, view, bars)
                q.check()
                assert not observer.keys, "another player saw the tracking HUD"
                print("PASS no journey marker shared with bystander", flush=True)
            finally:
                q.close()
                lab.wait("QdOther left the game", 20)
                lab.peers.remove(q)
                yard.send(lab, "save-all flush", "Saved the game", 40)
                yard.send(lab, "commonscheck", "COMMONS ready=true verified=1 basic=1 unsafe=0")
                yard.detach(lab, p)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__ == "__main__":
    main()
