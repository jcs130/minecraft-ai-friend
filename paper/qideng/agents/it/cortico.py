"""Mount the real Cortico World without a model or any active deployment."""
from pathlib import Path
import os
import queue
import subprocess
import sys
import threading
import time

from process_player import synthetic
from replay import prepare_run, options, assert_clean


def run(lab,seat,social=False):
    entry=Path(os.environ["QIDENG_TS_LAUNCH"]).resolve()
    framework=Path(os.environ["QIDENG_FRAMEWORK"]).resolve()
    node=os.environ["QIDENG_NODE"]
    with lab.run(),synthetic(lab,seat,companion=not social) as profile:
        if social:
            from nearby import Neighbor,move
            guest=Neighbor(lab,"QdOther").start()
            guest.wait("首次 /register")
            guest.register()
            guest.wait("验证通过",20)
            guest.wait("栖灯手册",20)
        args=[node,"--import",(framework/"node_modules/tsx/dist/loader.mjs").as_uri(),
              "--import",(framework/"src/extensions/runtime.ts").as_uri(),
              str(entry/"it/world_check.ts"),"--social" if social else "--fixture",str(profile),sys.executable,seat[4]]
        if social:
            args.append(str(guest.uuid))
        with subprocess.Popen(args,cwd=entry,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                text=True,encoding="utf8",errors="replace") as child:
            lines=queue.Queue()
            def listen():
                for line in child.stdout:
                    if line.startswith(("PASS ","ONLINE","TRAVEL")):
                        print(line.strip(),flush=True)
                        lines.put(line.strip())
                lines.put(None)
            threading.Thread(target=listen,daemon=True).start()
            def wait(expected):
                while True:
                    s=lines.get(timeout=46)
                    if s is None:
                        raise AssertionError("fixture exited before "+expected)
                    if s.startswith(expected):
                        return
            try:
                wait("ONLINE")
                lab.send("time set day")
                if social:
                    move(lab,"QdCity","0.5 71 0.5")
                    move(lab,"QdOther","2.5 71 0.5")
                    child.stdin.write("listen\n")
                    child.stdin.flush()
                    guest.say("！@QdCity 这句不是近聊。")
                    time.sleep(.4)
                    guest.say("@QdCity 要去看桥吗？")
                    guest.wait("好，一起去看桥。",18)
                    wait("PASS idle subscription")
                    assert child.wait(20)==0
                    lab.wait("QdCity left the game",10)
                    lab.send("list")
                    lab.wait("1 of a max",10)
                    print("PASS ordinary guest still online after the hosted role stopped",flush=True)
                    guest.close()
                    lab.wait("QdOther left the game",10)
                else:
                    lab.send("tp QdCity 8.5 -60 8.5")
                    lab.wait("Teleported QdCity")
                    lab.send("give QdCity oak_log 1")
                    time.sleep(.8)
                    child.stdin.write("walk\n")
                    child.stdin.flush()
                    wait("TRAVEL")
                    lab.send("execute in minecraft:the_end run tp QdCity 8.5 150 8.5")
                    lab.wait("Teleported QdCity",12)
                    lab.send("execute in minecraft:the_end run fill 4 145 4 12 145 12 stone")
                    lab.wait("filled",8)
                    time.sleep(.75)
                    notify=Path(str(profile)+".travel")
                    notify.write_text("ready",encoding="ascii")
                    wait("PASS regular action rejected")
                    lab.send("execute in minecraft:overworld run tp QdCity 8.5 -60 8.5")
                    lab.wait("Teleported QdCity")
                    time.sleep(.7)
                    lab.send("qdr spawn QdCity")
                    lab.wait("P2 SPAWN loaded=12")
                    time.sleep(.6)
                    notify.write_text("talk",encoding="ascii")
                    wait("PASS correct resident")
                assert child.wait(20)==0
                lab.send("list")
                lab.wait("0 of a max",10)
                if social:
                    lab.send("save-all flush")
                    lab.wait("Saved the game",20)
                print("PASS World shutdown releases only its own account",flush=True)
            finally:
                if child.poll() is None:
                    child.stdin.close()
                    try:
                        child.wait(25)
                    except subprocess.TimeoutExpired:
                        child.terminate()


if __name__=="__main__":
    social="--social" in sys.argv
    if social:
        sys.argv.remove("--social")
        from nearby import environment
        lab,seat=environment(options())
    else:
        lab,seat=prepare_run(options())
        conf=lab.home/"plugins/QidengAgents/config.yml"
        conf.write_text(conf.read_text("ascii").replace("account: QdCity","account: QdCity\n    personal-companion: true"),"ascii")
    try:
        run(lab,seat,social)
    finally:
        assert_clean(lab)
