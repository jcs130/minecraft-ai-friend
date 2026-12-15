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


def run(lab,seat):
    entry=Path(os.environ["QIDENG_TS_LAUNCH"]).resolve()
    framework=Path(os.environ["QIDENG_FRAMEWORK"]).resolve()
    node=os.environ["QIDENG_NODE"]
    with lab.run(),synthetic(lab,seat) as profile:
        args=[node,"--import",(framework/"node_modules/tsx/dist/loader.mjs").as_uri(),
              "--import",(framework/"src/extensions/runtime.ts").as_uri(),
              str(entry/"it/world_check.ts"),"--fixture",str(profile),sys.executable,seat[4]]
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
                print("PASS World shutdown releases only its own account",flush=True)
            finally:
                if child.poll() is None:
                    child.stdin.close()
                    try:
                        child.wait(25)
                    except subprocess.TimeoutExpired:
                        child.terminate()


if __name__=="__main__":
    lab,seat=prepare_run(options())
    try:
        run(lab,seat)
    finally:
        assert_clean(lab)
