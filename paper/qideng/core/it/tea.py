"""P1 replay on real Paper blocks, inventories, villager Brain and protocol players."""
import time
import re
from lab import Lab, options

MEDIC = "@e[type=villager,tag=qmed,limit=1]"
KEEPER = "@e[type=villager,tag=qkeep,limit=1]"
NEXT = "@e[type=villager,tag=qnext,limit=1]"


def setup(lab):
    tea = lab.join()
    other = lab.join("QdOther")
    lab.send("time set day")
    lab.send("tp QdTea 0.5 -60 0.5")
    lab.send("tp QdOther 0.5 -60 -5.5")
    time.sleep(1)
    lab.send("fill -12 -61 -12 25 -61 12 minecraft:stone")
    lab.send("fill -12 -60 -12 25 -54 12 air")
    lab.send("setblock 11 -60 0 barrel")
    lab.send('summon villager 2.5 -60 0.5 {Tags:["qmed"],PersistenceRequired:1b}')
    lab.send('summon villager 0.5 -60 3.5 {Tags:["qkeep"],PersistenceRequired:1b}')
    lab.send('summon villager 3.5 -60 -4.5 {Tags:["qnext"],PersistenceRequired:1b}')
    lab.send(f"qd bind {MEDIC} {KEEPER} QdTea 11 -60 0 confirm")
    lab.wait("BOUND", 5)
    return tea, other


def stock(lab, clear=True):
    if clear:
        lab.send("clear QdTea")
    lab.send("item replace block 11 -60 0 container.0 with bread 2")
    lab.send("tp QdTea 0.5 -60 0.5")
    lab.send(f"tp {MEDIC} 2.5 -60 0.5")
    time.sleep(.4)


def invite(lab, tea):
    lab.send(f"tp {KEEPER} 0.5 -60 3.5")
    time.sleep(.2)
    tea.command("qd invite keeper")
    lab.wait("QD reply REFUSED", 4)
    tea.command("qd invite medic")
    lab.wait("QD reply LATER", 4)
    time.sleep(2.2)
    lab.send(f"tp {MEDIC} 2.5 -60 0.5")
    time.sleep(.2)
    tea.command("qd invite medic")
    lab.wait("QD reply ACCEPTED", 4)


def order(peer, key, to="QdTea"):
    peer.command(f"qd order {key} {to}")


def delivered(lab, key, credit):
    line = lab.wait(f"QD order={key} phase=DELIVERED credit={credit} stock=0/0/2", 32)
    match = re.search(r"pickup=(\d+\.\d+) arrival=(\d+\.\d+)", line)
    if not match or max(map(float, match.groups())) > 1.5:
        raise AssertionError(line)
    lab.wait("release=DELIVERED .*active=0 schedule=vanilla")
    lab.send("clear QdTea bread 0")
    lab.wait("Found 2 .*QdTea", 4)


def basic(lab, tea, other):
    stock(lab)
    invite(lab, tea)
    order(tea, "tea01")
    lab.wait("QD order=tea01 phase=RESERVED credit=0 stock=2/0/0")
    lab.wait("QD order=tea01 phase=IN_TRANSIT credit=0 stock=0/2/0", 32)
    delivered(lab, "tea01", 1)
    order(tea, "tea01")
    lab.wait("QD reply order=tea01 phase=DELIVERED credit=1")
    order(tea, "tea01", "QdOther")
    lab.wait("QD reply CONFLICT")
    order(other, "tea01", "QdOther")
    lab.wait("QD reply DENIED")
    lab.send("clear QdTea bread 0")
    lab.wait("Found 2 .*QdTea", 4)
    tea.command("qd part")
    lab.wait("QD reply PARTED")
    order(tea, "revoked")
    lab.wait("QD reply DENIED")
    lab.send(f"tp {MEDIC} 2.5 -60 0.5")
    time.sleep(.2)
    tea.command("qd invite medic")
    lab.wait("QD reply ACCEPTED")
    lab.send("qd inspect")
    lab.wait(r"profile=apothecary skills=\[herbalism\] meetings=2 departures=1 permission=true credit=1")
    print("PASS P1-01/02/06", flush=True)


if __name__ == "__main__":
    lab = Lab(options())
    with lab.run():
        tea, other = setup(lab)
        basic(lab, tea, other)
