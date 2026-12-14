"""Restart at three journal boundaries. --abrupt terminates only this lab's child."""
import json
import sqlite3
import time
from tea import setup, stock, invite, order, MEDIC, Lab, options


def verify(lab, key, expected, credit):
    database = lab.home / "plugins/QidengCore/tea.db"
    with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
        rows = {k: json.loads(v) for k, v in db.execute("SELECT key,value FROM states")}
    db.close()
    resident = rows["resident:medic"]
    entry = rows["order:medic:" + key]
    if entry["phase"] != expected or resident["credit"] != credit:
        raise AssertionError((entry["phase"], resident["credit"]))
    if expected == "DELIVERED" and ("open" in resident or entry["settledCredit"] != credit):
        raise AssertionError("pending or incorrect credit")
    print("P1 journal", key, expected, credit, flush=True)


def interrupt(lab, tea, window, abrupt):
    stock(lab)
    if abrupt:
        lab.send("save-all flush")
        lab.wait("Saved the game", 20)
    lab.send("qd pause " + window)
    lab.wait("ARMED")
    order(tea, window)
    lab.wait("release=INTERRUPT_" + window, 35)
    if abrupt:
        lab.interrupted = True
        lab.proc.kill()
        lab.proc.wait(15)
        print("abrupt process exit", window, flush=True)


if __name__ == "__main__":
    args = options(interruption=True)
    lab = Lab(args)
    phases = [("before", "RESERVED"), ("transit", "IN_TRANSIT"), ("after", "GIVING")]
    with lab.run():
        tea, other = setup(lab)
        invite(lab, tea)
        interrupt(lab, tea, phases[0][0], args.abrupt)
    for credit, (key, phase) in enumerate(phases, 1):
        verify(lab, key, phase, credit - 1)
        with lab.run():
            tea = lab.join()
            time.sleep(1)
            lab.send("qd status")
            lab.wait("tasks=1 active=0 releases=0 pending=" + phase)
            lab.send("qd inspect")
            lab.wait("loaded=true stall=true active=false vanilla=true")
            order(tea, key)
            lab.wait(f"QD order={key} phase=DELIVERED credit={credit} stock=0/0/2", 35)
            order(tea, key)
            lab.wait(f"QD reply order={key} phase=DELIVERED credit={credit}")
            lab.send("clear QdTea bread 0")
            lab.wait("Found 2 .*QdTea", 4)
            verify(lab, key, "DELIVERED", credit)
            if credit < len(phases):
                interrupt(lab, tea, phases[credit][0], args.abrupt)
    print("PASS P1-04", flush=True)
