"""Private friend book on a fresh 777 Lab. Two correspondents and a nearby witness."""
from contextlib import closing
import sqlite3
import struct
import time

import village as t
from client import Client, _string, _varint
from natural import watch
from village import yard

LETTER, SENSITIVE, STALE = "QdBlueEnvelope", "QdDummySecret", "QdSealedReturn"
PUBLIC, AFTER = "QdCourtyardBell", "QdCourtyardEcho"
PRIVATE = (LETTER, SENSITIVE, STALE)


def seen(peer, counts, marker, seconds=10):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        peer.check()
        if counts[marker]:
            return
        time.sleep(.05)
    raise AssertionError("missing synthetic packet marker")


class Witness(Client):
    """Third fixture identity. No stored chat or raw disconnect text."""
    def _receive(self, ident, buf):
        if (self.phase, ident) in (("login", 0), ("configuration", 2), ("play", 0x20)):
            raise ConnectionError("witness disconnected")
        return super()._receive(ident, buf)


def witness(lab, owner, view):
    # access.Peer has two fixed identities. Keep those unchanged and use a third
    # ordinary loopback Client only inside the same prepared and checked Lab.
    assert owner._lab is lab and owner in lab.peers and owner.name == "QdCity"
    owner._guard()
    w = Witness(lab.port, "QdWitness")
    counts = watch(w, (*PRIVATE, PUBLIC, AFTER, "首次 /register", "验证通过", "想加你为好友", "已成为好友"))
    w.start()
    lab.peers.append(w)
    seen(w, counts, "首次 /register")
    assert w.name not in str(directory(view)["actions"]), "unverified account exposed"
    owner._guard()
    if w._sock.getpeername() != ("127.0.0.1", lab.port) or w.name in owner._accounts.passwords:
        raise RuntimeError("expected a fresh local witness")
    # Include the temporary registration value in access.assert_clean's redaction audit.
    value = owner._accounts.generate()
    owner._accounts.passwords[w.name] = value
    w.command(f"register {value} {value}")
    seen(w, counts, "验证通过", 20)
    yard.send(lab, "commonscheck", "COMMONS ready=true verified=3 basic=3 unsafe=0")
    return w, counts


def directory(view):
    time.sleep(.4)
    view.peer.command("menu friends")
    page = view.page("好友簿")
    assert "好友簿" in str(page["title"])
    return page


def press(view, page, label, words=None):
    # Use only the callback and typed input exposed to this player by Paper.
    options = [a["action"] for a in page["actions"] if label in str(a["label"])]
    assert len(options) == 1, ("missing or duplicate button", label)
    action, = options
    assert action["type"] == "minecraft:dynamic/custom" and action["id"] == "paper:dialog_click_callback"
    tag = bytes.fromhex("0a0b0002696400000004") + struct.pack(">4i", *action["additions"]["id"])
    if words is not None:
        assert "words" in str(page["inputs"])
        raw = words.encode()
        tag += b"\x08\x00\x05words" + struct.pack(">H", len(raw)) + raw
    tag += b"\x00"
    time.sleep(.35)
    view.peer._guard()
    view.peer._send(0x44, _string(action["id"]) + _varint(len(tag)) + tag)


def detail(view, name):
    press(view, directory(view), name)
    return view.page(name)


def compose(view):
    press(view, detail(view, "QdOther"), "私聊")
    return view.page("只发给 QdOther")


def storage(lab, expected):
    file = lab.home / "plugins/QidengCommons/friends.sqlite"
    with closing(sqlite3.connect(file.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        assert db.execute("pragma quick_check").fetchone() == ("ok",)
        rows = db.execute("select a,b,a_name,b_name from friends").fetchall()
        assert len(rows) == int(bool(expected)), "unexpected persisted friendship count"
        if expected:
            a, b, x, y = rows[0]
            assert {a: x, b: y} == expected, "unexpected friendship identities"
    assert not any(s.encode() in file.read_bytes() for s in PRIVATE), "letter persisted"


def depart(lab, peer, remaining):
    # Stagger exits and keep one verified player in the lab through a save.
    peer.check()
    peer.close()
    lab.wait(peer.name + " left the game", 20)
    lab.peers.remove(peer)
    yard.send(lab, "save-all flush", "Saved the game", 45)
    yard.send(lab, "commonscheck", f"COMMONS ready=true verified={remaining} basic={remaining} unsafe=0")


def first(lab):
    p, view = t.enter(lab)
    q, other = t.enter(lab, "QdOther", 2)
    received = watch(q, (*PRIVATE, PUBLIC))
    w, observed = witness(lab, p, view)
    for peer, x in ((p, 0), (q, 1), (w, 2)):
        yard.send(lab, f"tp {peer.name} {x}.5 71 7.5 0 -65", "Teleported " + peer.name)
    time.sleep(.6)
    press(view, detail(view, q.name), "加为好友")
    p.wait("已向 QdOther 发出好友邀请")
    q.wait("QdCity 想加你为好友")
    storage(lab, {})
    press(other, detail(other, p.name), "接受邀请")
    p.wait("你和 QdOther 已成为好友")
    q.wait("你和 QdCity 已成为好友")
    expected = {str(peer.uuid): peer.name for peer in (p, q)}
    storage(lab, expected)
    print("PASS unverified account hidden, invitation alone writes nothing, mutual consent saves one row", flush=True)

    message = compose(view)
    press(view, message, "只发给 QdOther", LETTER)
    q.wait(LETTER)
    time.sleep(.35)
    history=view.page("只发给 QdOther")
    assert LETTER in str(history["body"]) and other.pages.empty(), "sender transcript or unexpected modal"
    # A subsequent ordinary chat message must still reach both nearby players.
    p.say(PUBLIC)
    q.wait(PUBLIC)
    seen(w, observed, PUBLIC)
    press(view, compose(view), "只发给 QdOther", "密码是" + SENSITIVE)
    p.wait("登录口令")
    draft = compose(view)
    depart(lab, q, 2)
    press(view, draft, "只发给 QdOther", STALE)
    p.wait("对方暂时无法接收私信")
    p.say(AFTER)
    seen(w, observed, AFTER)
    assert received == {LETTER: 1, SENSITIVE: 0, STALE: 0, PUBLIC: 1}
    assert not any(observed[m] for m in (*PRIVATE, "想加你为好友", "已成为好友")), "bystander leak"
    print("PASS single delivery, credential filter, disconnect refusal and two public controls for the witness",
          flush=True)
    depart(lab, w, 1)
    yard.detach(lab, p)
    return expected


def restart(lab, expected):
    p, view = t.enter(lab, again=True)
    offline = detail(view, "QdOther")
    assert "移除好友" in str(offline["actions"]) and "加为好友" not in str(offline["actions"])
    q, other = t.enter(lab, "QdOther", 2, again=True)
    press(other, detail(other, p.name), "移除好友")
    confirmation = other.page("确认移除")
    storage(lab, expected)
    assert "移除好友" in str(detail(view, q.name)["actions"])
    press(other, confirmation, "确认移除")
    q.wait("已解除好友关系")
    storage(lab, {})
    assert "加为好友" in str(detail(view, q.name)["actions"])
    depart(lab, q, 1)
    assert q.name not in str(directory(view)["actions"]), "removed offline friend still listed"
    yard.detach(lab, p)
    print("PASS restart, offline friend, reciprocal visibility and explicit removal confirmation", flush=True)


def main():
    lab, udp = t.prepare(yard.base.options())
    print("CORRESPONDENCE LAB", lab.home.name, flush=True)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            expected = first(lab)
        storage(lab, expected)
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            restart(lab, expected)
        storage(lab, {})
        t.clean(lab, extra_private=PRIVATE)
    finally:
        yard.base.assert_clean(lab)


if __name__ == "__main__":
    main()
