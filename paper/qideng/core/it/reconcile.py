"""Independent contradiction test. Only changes the disposable world's barrel."""
from recovery import verify
from tea import Lab, options, setup, invite, stock, order
import time


if __name__ == "__main__":
    lab = Lab(options())
    with lab.run():
        tea, _ = setup(lab)
        invite(lab, tea)
        stock(lab)
        order(tea, "stopnow")
        lab.wait("QD reply order=stopnow phase=RESERVED")
        tea.command("qd part")
        lab.wait("release=REVOKED .*active=0")
        verify(lab, "stopnow", "CANCELLED", 0)
        lab.send("execute if items block 11 -60 0 container.0 bread")
        lab.wait("Test passed.*2")
        tea.command("qd invite medic")
        lab.wait("QD reply ACCEPTED")
        lab.send("qd pause after")
        lab.wait("ARMED")
        order(tea, "check")
        lab.wait("release=INTERRUPT_after", 35)
        verify(lab, "check", "GIVING", 0)
        # Counter was empty. Simulate a competing writer without touching any bread.
        lab.send("item replace block 11 -60 0 container.0 with stone 1")
        lab.wait("Replaced 1 slot")
    with lab.run():
        tea = lab.join()
        time.sleep(1)
        for _ in range(2):
            order(tea, "check")
            lab.wait("QD reply order=check phase=RECONCILE credit=0")
            verify(lab, "check", "RECONCILE", 0)
        order(tea, "other")
        lab.wait("QD reply BUSY")
        lab.send("clear QdTea bread 0")
        lab.wait("Found 2 .*QdTea")
        lab.send("execute if items block 11 -60 0 container.0 stone")
        lab.wait("Test passed.*1")
    verify(lab, "check", "RECONCILE", 0)
    print("PASS active revocation, contradictory evidence freezes retries, no credit or reissue")
