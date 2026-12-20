"""Traverse the real generated settlements with an unmodified protocol 777 connection."""
import re
import time
from world import provision
from lab import options
from city import city, voice

failures = []


def report(lab, command, pattern, seconds=12):
    lab.send(command)
    line = lab.wait(pattern, seconds)
    print(line, flush=True)
    return line


def travel(lab,x,y,z,delay=2):
    report(lab, f"tp QdCity {x+.5} {y} {z+.5}", "Teleported QdCity", 35)
    time.sleep(delay)


def status(lab, pattern, timeout=20):
    end = time.monotonic() + timeout
    while True:
        lab.send("trail status")
        reply = lab.wait("FRONTIER homes=", 12)
        if re.search(pattern,reply):
            print(reply,flush=True)
            return reply
        if time.monotonic()>end:
            raise AssertionError((pattern,reply))
        time.sleep(.5)


def audit(lab, kind, style):
    for attempt in range(8):
        lab.send(f"trail audit {kind} {style}")
        lines = [lab.wait("ROUTE "+kind, 15) for _ in range(5 if kind=="HOME" else 1)]
        if not any("length=-2" in line for line in lines):
            break
        time.sleep(1)
    for line in lines:
        print(line,flush=True)
        if "length=-" in line:
            failures.append(line)


def travel_roads(lab):
    for mode in range(4):
        low, high = (-112,112) if mode<2 else (-112,0)
        for start in range(low,high,32):
            stop=min(start+32,high)
            mid=(start+stop)//2
            x,z=(mid,0 if mode==0 else -112) if mode<2 else (-56 if mode==2 else 56,mid)
            travel(lab,x,115,z,.8)
            result=report(lab,f"trail audit road {start} {stop} {mode}","ROAD (PASS|FAIL)")
            if "FAIL" in result:
                failures.append(result)


def visit(lab):
    report(lab, "datapack list enabled",r"enabled:.*(?:Terralith|DungeonsAndTaverns)")
    peer=lab.join("QdCity")
    lab.send("gamemode creative QdCity")
    lab.send("time set noon")
    peer.command("trail")
    lab.wait("issued server command: /trail")
    for style,(x,y) in enumerate(((0,70),(-112,84),(112,77))):
        travel(lab,x,y+1,22)
        status(lab, rf"homes={5*(style+1)} .*born={5*(style+1)} ")
        if style == 0:
            report(lab,"trail audit sellout","SELL OUT uses=4")
            status(lab,"refills=0")
            lab.send("time add 24000")
            status(lab,"refills=1")
        audit(lab,"HOME",style)
        travel(lab,x,y+1,-1)
        audit(lab,"INN",style)
        travel(lab,x,y+10,-42)
        audit(lab,"HALL",style)
        travel(lab,x,y+20,-114)
        audit(lab,"VAULT",style)
    status(lab,r"registeredJobs=13")
    travel_roads(lab)
    travel(lab,0,71,22)
    status(lab,r"homes=15 .*refills=1")
    lab.send("effect give QdCity resistance 300 4 true")
    lab.send("gamemode survival QdCity")
    for i,(x,y,z) in enumerate(((0,80,-150),(-120,80,-151),(124,72,-129))):
        travel(lab,x,y,z)
        status(lab,rf"mobs=3 bosses=1 ambushes=0 waves={i+1} ")
        report(lab,"execute if entity @e[tag=qd_boss]",r"Test passed.*1")
        report(lab,"damage @e[tag=qd_boss,limit=1] 500 minecraft:player_attack by QdCity","Applied .*damage")
        status(lab,rf"bosses=0 .*rewards={i+1}")
        travel(lab,0,71,0)
        status(lab,"encounters=0 mobs=0")
    lab.send("time set midnight")
    travel(lab,75,87,-72)
    status(lab,"mobs=2 bosses=0 ambushes=1 waves=4")
    travel(lab,0,71,0)
    status(lab,"encounters=0 mobs=0 .*cooldowns=4")
    lab.send("time set day")
    peer.check()


def settle(lab):
    for peer in lab.peers:
        peer.close()
    lab.peers.clear()
    lab.wait("QdCity left the game")
    # Let pending outer chunk generation and main-thread POI updates drain before shutdown.
    time.sleep(8)


def check_log(lab):
    log=(lab.home / "logs/latest.log").read_text("utf-8",errors="replace")
    for phrase in ("FRONTIER ready biomes=95 structures=153", "FRONTIER enabled lab=true"):
        if phrase not in log:
            raise AssertionError(phrase)
    if " ERROR]" in log:
        raise AssertionError("Paper errors during replay, inspect latest.log")


def main():
    args=options()
    lab, udp=city(args)
    provision(lab,args)
    folder=lab.home/"plugins/QidengResidents"
    folder.mkdir()
    (folder/"config.yml").write_text("frontier-shops: true\n","ascii")
    with lab.run():
        voice.check_udp(lab.proc.pid,udp)
        report(lab,"qdvoice status","QDVOICE ready=true residents=true")
        report(lab,"qdvoice codec","QDVOICE codec=PASS frames=50 samples=48000 .*packets=0")
        visit(lab)
        settle(lab)
    check_log(lab)
    with lab.run():
        peer=lab.join("QdCity")
        travel(lab,0,71,20)
        status(lab,r"homes=15 .*born=0 .*registeredJobs=13")
        travel(lab,0,80,-150)
        status(lab,"encounters=0 mobs=0 bosses=0 ambushes=0 waves=0 .*cooldowns=4")
        peer.check()
        settle(lab)
    check_log(lab)
    if failures:
        raise AssertionError(failures)
    print("PASS frontier production blocks, roads, villages, encounters and restart")


if __name__=="__main__":
    main()
