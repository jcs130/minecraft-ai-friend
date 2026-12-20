"""Authenticated real player -> native partner menu -> growth, lifecycle and readback."""
from replay import *
import queue
import struct
from host.wire777 import vi
from cloud.sky_verify import nbt


def step(wire,ok,why,timeout=6):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        row=wire.read()
        if ok(row):
            return row
        time.sleep(.12)
    print("observed",why,row["facts"].get("companion"),row["facts"]["menu"],wire.window,
          [(e["type"],e.get("intent"),e["seq"]) for e in row["events"][-4:]],flush=True)
    raise AssertionError(why)


def buddy(r):
    return r["facts"].get("companion",{})


class MenuPlayer(LocalPlayer):
    """Observe the server's native dialog on the authenticated Lab connection."""
    def __init__(self,*seat):
        super().__init__(*seat)
        self.pages=queue.Queue(8)

    def _window(self,pid,buf):
        if pid==0x8f:
            self.pages.put_nowait(buf.read())
        else:
            super()._window(pid,buf)

    def choose(self,title,caption):
        raw=self.pages.get(timeout=8)
        assert raw[:2]==b"\x00\x0a" and not self.window
        page=nbt(raw[1:2]+bytes(2)+raw[2:])
        assert page["type"]=="minecraft:multi_action" and title in str(page["title"])
        action,=[a["action"] for a in page["actions"] if caption in str(a["label"])]
        assert action["type"]=="minecraft:dynamic/custom" and action["id"]=="paper:dialog_click_callback"
        tag=bytes.fromhex("0a0b0002696400000004")+struct.pack(">4i",*action["additions"]["id"])+b"\x00"
        time.sleep(.35)
        self._packet(0x44,string(action["id"])+vi(len(tag))+tag)


def emit(wire,words):
    wire._packet(7,string("partner"+(" "+words if words else "")))


def alert(wire,before,intent):
    return step(wire,lambda r:any(e.get("intent")==intent and e["seq"]>before and e["type"]=="partner_reply" for e in r["events"]),"no reply "+intent)


def start(lab,seat):
    with lab.run():
        wire=MenuPlayer(*seat)
        try:
            wire.connect(before_auth=lambda p:register(lab,p))
            lab.send("time set day")
            lab.send("tp QdCity 8.5 -60 8.5")
            lab.wait("Teleported QdCity")
            time.sleep(.65)
            first=buddy(step(wire,lambda s:buddy(s).get("state")=="present","free welcome",10))
            assert not first["careConsent"]
            print("PASS verified account received a companion without commands, generation",first["generation"],flush=True)
            epoch=wire.menu_epoch
            emit(wire,"classic")
            wire.choose("我的伙伴","行装与名字")
            wire.choose("行装与名字","旅店学徒")
            wire.choose("我的伙伴","合上手册")
            step(wire,lambda s:buddy(s).get("role")=="旅店学徒","native role change")
            assert not wire.window and wire.menu_epoch==epoch
            print("PASS /partner classic uses native 0x8f dialogs and 0x44 actions, no container",flush=True)
            emit(wire,"name 萤草")
            row=step(wire,lambda s:buddy(s).get("name")=="萤草","rename")
            assert buddy(row)["actorId"]==first["actorId"] and buddy(row)["role"]=="旅店学徒"
            emit(wire,"ask work")
            r=alert(wire,row["sequence"],"work")
            answer=next(e for e in r["events"] if e.get("intent")=="work")
            assert answer["voiceQueued"] is False and answer["uuid"]==buddy(row)["bodyUuid"]
            first=buddy(row)
            print("PASS persona/alias, private event same speaker, no unauthorized voice",flush=True)
            # A teacher in the resident roster. A random mob or the partner itself does not qualify.
            emit(wire,"allow")
            time.sleep(.35)
            assert not buddy(wire.read())["careConsent"]
            lab.send("tp QdCity 36.5 -60 36.5")
            lab.wait("Teleported QdCity")
            far=buddy(step(wire,lambda s:buddy(s).get("generation",0)>first["generation"],"follow",timeout=10))
            assert far["actorId"]==first["actorId"] and far["bodyUuid"]!=first["bodyUuid"]
            lab.send("tp QdCity 35.5 -60 35.5")
            lab.wait("Teleported QdCity")
            time.sleep(.35)
            before=buddy(wire.read())
            lab.send("qdr spawn QdCity")
            lab.wait("P2 SPAWN loaded=12",8)
            # Keep registered cleric in reach so the lesson is deterministic while still testing actual AI control.
            stand=buddy(wire.read())["position"]
            roster=(lab.home/"plugins/QidengResidents/roster.properties").read_text("ascii")
            teacher=str(uuid.UUID(re.search("(?m)^r01=(.+)$",roster).group(1)))
            lab.send(f"tp {teacher} {stand[0]+1} {stand[1]} {stand[2]+1}")
            lab.wait("Teleported")
            time.sleep(.25)
            seq=wire.read()["sequence"]
            emit(wire,"study")
            studied=alert(wire,seq,"study")
            assert not buddy(studied)["careConsent"]
            emit(wire,"allow")
            armed=step(wire,lambda s:buddy(s).get("careConsent"),"consent")
            print("PASS distant catch-up, fresh body; learned only with registered teacher, granted care",flush=True)
            lab.send("gamerule minecraft:natural_health_regeneration false")
            lab.send("damage QdCity 11 minecraft:generic")
            treated=alert(wire,armed["sequence"],"care")
            assert 13<=treated["facts"]["health"]<20
            print("PASS care was actually applied HP",treated["facts"]["health"],flush=True)
            emit(wire,"deny")
            step(wire,lambda r:not buddy(r).get("careConsent"),"revoked")
            emit(wire,"off")
            step(wire,lambda r:buddy(r).get("state")=="paused","paused")
            lab.send("execute if entity @e[tag=qd_private_companion]")
            lab.wait("Test failed")
            emit(wire,"on")
            active=buddy(step(wire,lambda s:buddy(s).get("state")=="present","resume",8))
            assert active["generation"]>far["generation"] and not active["careConsent"]
            print("PASS pause removes actual body, resume requires new permission")
        finally:
            wire.close()
        lab.wait("QdCity left the game")
        lab.send("execute if entity @e[tag=qd_private_companion]")
        lab.wait("Test failed")
        time.sleep(3)
        other=LocalPlayer(*seat)
        try:
            Peer(lab,"QdCity")._guard()
            other.connect(lab._access_accounts.passwords["QdCity"])
            reconnect=buddy(step(other,lambda r:buddy(r).get("state")=="present","reconnect"))
            assert reconnect["name"]=="萤草" and reconnect["actorId"]==first["actorId"]
            assert reconnect["bodyUuid"]!=active["bodyUuid"] and reconnect["generation"]>active["generation"]
            assert not reconnect["careConsent"]
            print("PASS logout removed body, session reconnect with stable identity and name",flush=True)
        finally:
            other.close()
            time.sleep(2)
    import sqlite3
    with sqlite3.connect(lab.home/"plugins/QidengAgents/partners.sqlite") as db:
        assert db.execute("select days,lessons,care from partners").fetchall()==[(1,1,1)]
    with sqlite3.connect(lab.home/"plugins/QidengGrowth/growth.sqlite") as db:
        assert db.execute("select xp,mana from pupils where id=?",(first["actorId"],)).fetchall()==[(1,12)]
        print("PASS growth ledger checked once",flush=True)


if __name__=="__main__":
    lab,seat=prepare_run(options())
    try:
        start(lab,seat)
    finally:
        assert_clean(lab)
