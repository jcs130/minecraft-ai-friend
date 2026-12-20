"""Disposable Paper 26.3, two lifecycles. No existing server or player database."""
from pathlib import Path
import gzip
import os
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
    plugins=lab.home/"plugins"
    bridge=build("skyvoice",args.cache,[jar,plugins/"qideng-voice.jar"])
    shutil.copy2(bridge,plugins)
    speech=os.getenv("QIDENG_LOCAL_SPEECH")
    if speech:
        home=Path(speech).resolve(strict=True)
        paths=["tts.cast=qiandeng"] if (home/"tts/qiandeng.local.json").is_file() else []
        for mode in ("asr","tts"):
            binary=home/(mode+"-env")/("Scripts/python.exe" if os.name=="nt" else "bin/python")
            paths.extend([f"{mode}.python={binary.as_posix()}",f"{mode}.home={(home/mode).as_posix()}"])
        folder=plugins/"QidengSkyVoice"
        folder.mkdir()
        (folder/"local.properties").write_text("\n".join(paths)+"\n","utf-8")
    try:
        with lab.run():
            sky=check_ready(lab)
            base.test(lab,"skyvoice status",f"SKYVOICE local={str(bool(speech)).lower()} asr=false tts=false pending=0")
            if speech:
                base.test(lab,"skyvoice probe","SKYVOICE probe=PASS synthetic=true packets=0",45)
                cast="qiandeng" if "tts.cast=qiandeng" in paths else "builtin"
                base.test(lab,"skyvoice status",f"SKYVOICE local=true asr=true tts=true pending=0 text=true cast={cast}")
                print("PASS cast="+cast,flush=True)
                print("PASS anonymous pipes, local synthetic Mandarin task round trip",flush=True)
            base.test(lab,"qdvoice codec","QDVOICE codec=PASS frames=50 samples=48000 .*packets=0 segment=true")
            p=base.enter(lab)
            p.command("qdvoice on")
            p.wait("本次会话只听居民")
            p.command("qdvoice talk")
            p.wait("请先连接语音")
            p.command("qdvoice off")
            p.wait("talk=false")
            print("PASS no SVC client, voice input refused",flush=True)
            lab.send("item replace entity QdCity hotbar.4 with minecraft:gold_ingot 5")
            before=_inventory(lab).split("entity data:")[-1]
            assert "gold_ingot" in before
            check_sky(lab,p)
            check_services(lab,p)
            assert before==_inventory(lab).split("entity data:")[-1], "unexpected inventory change"
            print("PASS original survival inventory unchanged",flush=True)
            p.check()
            # Re-create the previous ranks deployment in this temporary world only.
            for node in ("voicechat.speak","voicechat.listen"):
                base.test(lab,"lp group default permission unset "+node,"(?i)"+node)
            depart(lab,p)
        flags=plugins/"QidengCommons/config.yml"
        seeded=flags.read_text("utf8")
        assert "voice-permissions-v1: true" in seeded
        flags.write_text(seeded.replace("voice-permissions-v1: true","voice-permissions-v1: false"),"utf8")
        sign=plugins/"QidengSky/config.yml"
        fresh=sign.read_bytes()
        legacy=fresh.replace("西北星环圣塔 · 极速试炼".encode(),"西北星环圣塔 · 封印中".encode()).replace(
            "右键开启单人 3 波速通 · 轻羽赐福可滑翔".encode(),"星塔尚未开启 · 右键返回导览".encode())
        assert legacy!=fresh
        sign.write_bytes(legacy)
        with lab.run():
            assert sky==check_ready(lab)
            base.test(lab,"execute in qideng:sky positioned -67.5 110 -76.5 run data get entity "
                      "@e[type=minecraft:text_display,distance=..4,sort=nearest,limit=1] text","极速试炼.*3 波速通")
            assert sign.read_bytes()==legacy
            print("PASS qd29 spire sign upgraded without writing configuration",flush=True)
            base.test(lab,"skyvoice status",f"SKYVOICE local={str(bool(speech)).lower()} asr=false tts=false pending=0")
            p=base.enter(lab,again=True)
            assert "voice-permissions-v1: true" in flags.read_text("utf8")
            print("PASS previous rank seed migrated, login required, verified speak and listen",flush=True)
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
