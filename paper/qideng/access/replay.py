"""Verify local accounts on fresh loopback Paper. No player or desktop instance is used."""
import re
import shutil
import time
from peer import Peer, prepare, assert_clean
from lab import options
from accounts import artifacts, provision
from city import city, voice
from frontier import world


def status(lab, members, waiting):
    expected=f"ACCESS active=true verified={members} pending={waiting} pendingVoice=0"
    for _ in range(24):
        lab.send("qdaccess")
        line=lab.wait("ACCESS active=",10)
        if expected in line:
            print(line,flush=True)
            return
        time.sleep(.25)
    raise AssertionError("unexpected authentication counters")


def check(lab):
    p=Peer(lab,"QdCity").start()
    p.wait("首次 /register")
    status(lab,0,1)
    p.command("qd status")
    p.command("qdlamp")
    p.command("trail")
    time.sleep(.4)
    lab.send("qdaccess")
    lab.wait(r"pendingVoice=0 denied=[3-9]")
    lab.send("trail status")
    lab.wait("FRONTIER homes=0 ")
    p.register(mismatch=True)
    p.wait("密码不相同")
    status(lab,0,1)
    p.register()
    p.wait("验证通过",20)
    status(lab,1,0)
    p.command("trail")
    p.wait("灯河驿路")
    p.command("qdvoice on")
    p.wait("NO_VOICE")
    lab.send("tp QdCity 0.5 71 22.5")
    lab.wait("Teleported QdCity")
    for _ in range(24):
        time.sleep(.5)
        lab.send("trail status")
        if "homes=5 " in lab.wait("FRONTIER homes="):
            break
    else:
        raise AssertionError("verified player did not activate shops")
    print("PASS register confirmation, login gate and voice permissions",flush=True)
    p.close()
    lab.wait("QdCity left the game")
    time.sleep(2)
    other=Peer(lab,"QdOther").start()
    other.wait("首次 /register")
    status(lab,0,1)
    other.register()
    other.wait("验证通过",20)
    status(lab,1,0)
    p=Peer(lab,"QdCity").start()
    p.wait("首次 /register")
    status(lab,1,1)
    p.login(mismatch=True)
    p.wait_kick("错误的密码",20)
    status(lab,1,0)
    print("PASS two synthetic accounts behind one address, wrong login rejected",flush=True)


def main():
    args=options()
    jars=artifacts(args.cache)
    lab,udp=city(args)
    world.provision(lab,args)
    folder=lab.home/"plugins/QidengResidents"
    folder.mkdir()
    (folder/"config.yml").write_text("frontier-shops: true\n", "ascii")
    prepare(lab)
    provision(lab.home,jars)
    cache=args.cache/"auth-libraries"
    if cache.is_dir():
        shutil.copytree(cache,lab.home/"libraries")
    try:
        with lab.run():
            voice.check_udp(lab.proc.pid,udp)
            check(lab)
            time.sleep(6)
        with lab.run():
            p=Peer(lab,"QdCity").start()
            p.wait("首次 /register")
            status(lab,0,1)
            p.login()
            p.wait("验证通过",20)
            status(lab,1,0)
            print("PASS restart, no IP auto-login, original password accepted",flush=True)
            time.sleep(6)
        (lab.home/"plugins/qideng-access.jar").rename(lab.home/"access-disabled.jar")
        with lab.run():
            p=Peer(lab,"QdCity").start()
            p.wait_kick(re.compile("white|白名单",re.I),20)
            print("PASS empty whitelist rejects player when access plugin absent",flush=True)
    finally:
        assert_clean(lab)
    print("PASS test credentials absent from Paper log files",flush=True)


if __name__=="__main__":
    main()
