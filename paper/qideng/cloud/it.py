"""Disposable Paper 26.3, two lifecycles. No existing server or player database."""
from pathlib import Path
import gzip
import shutil
import sqlite3
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "commons"))
import replay as base
from build import build, SCHEMATIC
from sky_check import check_sky, check_sky_restart, check_services
from checks import _inventory


def check_ready(lab):
    base.test(lab, "sky status", "SKY ready=true key=qideng:sky npcs=6 pedestals=4 actors=24")
    base.test(lab, "execute in qideng:sky if block 0 96 10 minecraft:cracked_stone_bricks run say PlazaReady",
              "PlazaReady")
    return next(lab.home.glob("*/dimensions/qideng/sky/qideng-sky.instance")).read_text()


def depart(lab,p):
    # 26.3 drains outstanding POI updates on the main thread while the server is running.
    # Let the client disconnect and its surrounding normal-world generation settle before stop.
    p.close()
    lab.peers.remove(p)
    base.test(lab,"list","There are 0 of a max",15)
    time.sleep(12)
    base.test(lab,"save-all flush","Saved the game",45)


def main():
    args=base.options()
    jar=build("cloud",args.cache)
    lab,udp=base.setup(args)
    shutil.copy2(jar,lab.home/"plugins")
    try:
        with lab.run():
            sky=check_ready(lab)
            p=base.enter(lab)
            lab.send("item replace entity QdCity hotbar.4 with minecraft:gold_ingot 5")
            before=_inventory(lab).split("entity data:")[-1]
            assert "gold_ingot" in before
            check_sky(lab,p)
            p.command("sky")
            check_services(lab,p)
            assert before==_inventory(lab).split("entity data:")[-1], "unexpected inventory change"
            print("PASS original survival inventory unchanged",flush=True)
            p.check()
            depart(lab,p)
        with lab.run():
            assert sky==check_ready(lab)
            p=base.enter(lab,again=True)
            check_sky_restart(lab,p)
            p.check()
            depart(lab,p)
        directory=next(lab.home.glob("*/dimensions/qideng/sky"))
        subprocess.run([sys.executable,"-B",str(Path(__file__).with_name("sky_verify.py")),
                        str(directory),str(SCHEMATIC)],check=True)
        with sqlite3.connect(lab.home/"plugins/QidengSky/sky.db") as db:
            assert db.execute("SELECT coins, daily_feed_count, blessing FROM player_profiles WHERE name='QdCity'").fetchall()==[(50,1,"BLADE")]
            assert db.execute("SELECT COUNT(*) FROM economy_ledger WHERE reason LIKE 'forge:%'").fetchone()==(1,)
    finally:
        base.assert_clean(lab)
        for path in (lab.home/"logs").glob("*.log*"):
            with (gzip.open if path.suffix==".gz" else open)(path,"rb") as f:
                assert not any(b"/ERROR]" in line or b"ConcurrentModificationException" in line for line in f), path.name
    print("PASS sky UUID, landmarks, tea, blessing and login persisted",flush=True)


if __name__=="__main__":
    main()
