"""Two synthetic, authenticated 777 clients. Fresh loopback Paper and a fresh diary only."""
import sqlite3
import time

import village as t
from island import ROLES, sky
from village import yard

PRIVATE = ("我喜欢蓝色", "我喜欢红色", "我喜欢绿色", "我喜欢黄色", "我喜欢白色", "我喜欢黑色")


def contains_marker(wire, marker):
    # The visible reply header "木槿　" can also be the *end* of a public title.
    # Strip only those two exact titles for that header check, never the private text.
    if marker == "木槿　":
        for title in (" 对 木槿　", " 致 木槿　"):
            wire = wire.replace(title.encode(), b"")
    return marker.encode() in wire


def watch(peer, markers):
    """Count only fixed markers. Don't retain or print chat, packet dumps or credentials."""
    receive = peer._receive
    counts = {marker: 0 for marker in markers}

    def observe(ident, buf):
        if peer.phase == "play" and ident in (0x21, 0x42, 0x7C):
            for marker in counts:
                if contains_marker(buf.getvalue(), marker):
                    counts[marker] += 1
        return receive(ident, buf)

    peer._receive = observe
    return counts


def booklet(lab, p, view):
    # Protocol 777 sneak + swap. A held item must still swap normally.
    lab.send("item replace entity QdCity weapon.mainhand with minecraft:paper")
    lab.send("item replace entity QdCity weapon.offhand with minecraft:air")
    time.sleep(.4)
    p._send(0x2B, b"\x20")
    time.sleep(.25)
    p._send(0x29, b"\x07" + bytes(9) + b"\x01")
    time.sleep(.45)
    yard.send(lab, "execute if items entity QdCity weapon.offhand minecraft:paper run say QdSwapOk", "QdSwapOk")
    assert view.pages.empty()
    lab.send("item replace entity QdCity weapon.offhand with minecraft:air")
    time.sleep(.35)
    t._move(lab, "4.5 71 7.5 facing entity @e[tag=qd_resident_r01,limit=1] eyes")
    time.sleep(.5)
    p._send(0x29, b"\x07" + bytes(9) + b"\x02")
    profile=view.page("木槿")
    assert "码头药师" in str(profile["title"]) and "心愿" in str(profile["body"]), profile["title"]
    assert "item" in str(profile["body"][0]) and "云津里" in str(profile["body"][0]), profile["body"][0]
    assert "语音" in str(profile["actions"]) and "words" in str(profile["inputs"])
    view.choose(profile, "今日手记")
    journal=view.page("今日手记")
    assert "今晨" in str(journal["body"]) and "想做的事" in str(journal["body"])
    view.choose(journal, "返回小传")
    view.choose(view.page("木槿"), "合卷")
    p._send(0x2B, b"\x00")
    time.sleep(.4)
    print("PASS real empty-hand shortcut, item preserved, profile and daily journal",flush=True)


def ground(lab, p, q, view):
    lab.send("weather clear")
    lab.send("time set 1000")
    t._move(lab, "3.5 71 6.5")
    t._position(lab, 5)
    yard.send(lab, "tp QdOther 2.5 71 7.5", "Teleported QdOther")
    t._move(lab, "4.5 71 7.5 facing entity @e[tag=qd_resident_r01,limit=1] eyes")
    time.sleep(.7)
    booklet(lab, p, view)
    t._move(lab, "4.5 71 7.5 facing entity @e[tag=qd_resident_r01,limit=1] eyes")
    before = t.stats(lab, "r01")
    p.command("menu tools")
    p.wait("栖灯城务手册")
    p.wait("语音设置")
    p.wait("申请传送")
    # A player mention, shout and DM stay on their own channels even when looking at Mu Jin.
    p.say("@QdOther QdAddress")
    q.wait("QdAddress")
    p.say("！木槿，QdBroadcast")
    q.wait("QdBroadcast")
    p.command("msg QdOther 木槿，QdWhisper")
    q.wait("QdWhisper")
    assert t.stats(lab)["private"] == before["private"]

    # The resident walks while menus, channel controls and the private-message round trip run.
    # Refresh the actual line of sight immediately before testing a gaze-only sentence.
    t._move(lab, "4.5 71 2.5 0 9")
    time.sleep(.35)
    p.say(PRIVATE[0])
    p.say(PRIVATE[1])
    p.wait("稍等片刻", 10)
    after = t.until(lab, lambda d: d["private"] == before["private"]+1 and not d["pending"],
                    "one private gaze answer, second message throttled", 15, "r01")
    t.cmd(p, "memory r01", "对方喜欢蓝色")
    t.cmd(q, "memory r01", "还没有交往记录")
    t._move(lab, "4.5 71 7.5 90 -65")
    time.sleep(.7)
    for body in ("QdPublic", "木槿的药铺在哪 QdMention"):
        p.say(body)
        q.wait(body)
    time.sleep(.5)
    p.say("木槿，" + PRIVATE[2])
    named = t.until(lab, lambda d: d["private"] == after["private"]+1 and not d["pending"],
                    "named resident while looking away", 15, "r01")
    t.cmd(p, "memory r01", "对方喜欢绿色")
    t._move(lab, "0.5 71 22.5 0 0")
    time.sleep(.7)
    p.say("木槿，" + PRIVATE[3])
    p.wait("这句话没有发出")
    p.say("QdPublicAgain")
    q.wait("QdPublicAgain")
    assert t.stats(lab)["private"] == named["private"]
    print("PASS menu, public chat, shout, DM, player mention, distance, throttle and diary", flush=True)


def island(lab, p, q):
    with sky._observe(lab, p) as (wire, _):
        wire.arrive(lab, None, sky.HOME, sky.DEPARTURE)
        wire.arrive(lab, "sky", sky.SKY, sky.BRIDGE, yaw=180)
        slot, name, pos, *_ = ROLES[0]
        sky._warp(lab, wire, slot, name, pos)
        yard.send(lab, "execute at QdCity run tp QdOther ~ ~ ~", "Teleported QdOther", 20)
        time.sleep(.8)
        q._send(0x2C)
        before = t.stats(lab)
        p.say(name + "，" + PRIVATE[4])
        after = t.until(lab, lambda d: d["islandTurns"] == before["islandTurns"]+1 and not d["islandPending"],
                        "named island resident", 15)
        t.cmd(p, "memory 苏璃", "对方喜欢白色")
        t.cmd(q, "memory 苏璃", "还没有交往记录")
        # Move the observer back to the bridge so it cannot obstruct the gaze ray.
        x, y, z = sky.BRIDGE
        yard.send(lab, f"execute at QdCity run tp QdOther {x} {y} {z}", "Teleported QdOther")
        x, y, z = pos
        yard.send(lab, f"execute at QdCity run tp QdCity ~ ~ ~ facing {x} {y+1.25} {z}", "Teleported QdCity")
        time.sleep(1.5)
        p.say(PRIVATE[5])
        t.until(lab, lambda d: d["islandTurns"] == after["islandTurns"]+1 and not d["islandPending"],
                "look at the actual island mannequin", 15)
        t.cmd(p, "memory 苏璃", "对方喜欢黑色")


def diary(home):
    file = home / "plugins/QidengSociety/diary.sqlite"
    with sqlite3.connect(file.resolve().as_uri()+"?mode=ro", uri=True) as db:
        assert db.execute("pragma quick_check").fetchone() == ("ok",)
        rows = db.execute("select actor, visits, interest from bonds where peer like 'p:%' order by actor").fetchall()
        assert rows == [("r01", 2, "绿色"), ("suli", 2, "黑色")]
    print("PASS exactly two visits per actor, no bystander record or replay", flush=True)


def main():
    assert not contains_marker("闻潮 对 木槿　今天好呀".encode(), "木槿　")
    assert contains_marker("闻潮 对 木槿　我喜欢蓝色".encode(), PRIVATE[0])
    assert contains_marker("木槿　你好".encode(), "木槿　")
    args = yard.base.options()
    lab, udp = t.prepare(args, t.LOCAL)
    print("NATURAL LAB", lab.home.name, flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            p, view = t.enter(lab)
            q, _ = t.enter(lab, "QdOther", 2)
            try:
                leaks = watch(q, (*PRIVATE, "木槿　", "【苏璃】"))
                headers = watch(p, ("木槿　", "【苏璃】"))
                warnings = watch(p, ("附近 48 格内没有其他玩家收听",))
                ground(lab, p, q, view)
                island(lab, p, q)
                time.sleep(.5)
                assert not any(leaks.values()), ("bystander packet counts", tuple(leaks.values()))
                assert all(n >= 2 for n in headers.values()), ("missing positive control", tuple(headers.values()))
                assert not any(warnings.values()), "empty public audience warning in private chat"
                print("PASS no private packet for the bystander or public-channel warning", flush=True)
            finally:
                # HuskHomes writes the last location asynchronously on quit. Wait for the
                # observer to leave, keep one verified player online through a save, then exit.
                q.check()
                q.close()
                lab.wait("QdOther left the game", 20)
                lab.peers.remove(q)
                yard.send(lab, "save-all flush", "Saved the game", 40)
                yard.send(lab, "commonscheck", "COMMONS ready=true verified=1 basic=1 unsafe=0")
                yard.detach(lab, p)
        diary(lab.home)
        t.clean(lab, extra_private=PRIVATE)
    finally:
        yard.base.assert_clean(lab)


if __name__ == "__main__":
    main()
