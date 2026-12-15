"""Local, receive-only SVC on a real, consented personal partner. No public addresses."""
from pathlib import Path
import base64
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
sys.path.insert(0,str(ROOT/"skyvoice/it"))
import tea_voice as tea
from tea_voice import base,build
from life_check import _single,_move


def speak(lab,p,cp,udp,speaker,home):
    cmd=[build.jdk("java"),"-XX:ActiveProcessorCount=2","-Xmx192m","-cp",cp,"TeaPeer",str(udp),str(speaker)]
    with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,cwd=lab.home.parent) as peer:
        def write(b):
            peer.stdin.write(b+b"\n")
            peer.stdin.flush()
        try:
            write(tea.request_session(p,udp))
            assert peer.stdout.readline().strip()==b"CONNECTED"
            tea.payload(p,"voicechat:update_state",b"\x00")
            time.sleep(.5)
            write(b"listen")
            p.command("qdvoice on")
            p.wait("已绑定伙伴的私人语音")
            p.wait("QDVOICE state=READY")
            p.say("萤草，你是做什么的？")
            p.wait("一本没写完的食谱")
            info=peer.stdout.readline().strip()
            assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true",info), "missing SVC samples"
            sound=peer.stdout.readline().strip()
            print("PASS partner",info.decode(),flush=True)
            base.test(lab,"qdvoice status","active=0 submitted=1 .*failed=0 .*capture=false")
            p.command("qdvoice off")
            p.wait("state=OPT_OUT")
            write(b"stop")
            assert peer.wait(8)==0
        finally:
            if peer.poll() is None:
                peer.kill()
    text=base64.b64decode(tea.offline(home,"asr",sound),validate=True).decode()
    assert re.search("食谱|客人|口味|写完",text),"unexpected local recognition"
    print("PASS offline ASR on received frames matches baker background",flush=True)


def run(args,folder,home):
    lab,udp=base.setup(args)
    plugins=lab.home/"plugins"
    for glob in ("_remote.repositories","*.lastUpdated","resolver-status.properties"):
        for marker in (lab.home/"libraries").rglob(glob):
            marker.unlink()
    sky=build.build("cloud",args.cache)
    bridge=build.build("skyvoice",args.cache,[sky,plugins/"qideng-voice.jar"])
    jar=build.build("agents",args.cache,[plugins/f"qideng-{name}.jar" for name in ("residents","growth","voice")])
    for src in (sky,bridge,jar):
        shutil.copy2(src,plugins)
    if home:
        if not (home/"tts/qiandeng.local.json").is_file():
            raise ValueError("Local cast required")
        paths=["tts.cast=qiandeng"]
        for mode in ("asr","tts"):
            paths.extend([f"{mode}.python={tea.runtime(home,mode).as_posix()}",f"{mode}.home={(home/mode).as_posix()}"])
        cfg=plugins/"QidengSkyVoice/local.properties"
        cfg.parent.mkdir()
        cfg.write_text("\n".join(paths)+"\n","utf-8")
    cp=tea.compile_peer(folder,plugins/base.voice.SVC_NAME,args.cache)
    try:
        with lab.run():
            base.voice.check_udp(lab.proc.pid,udp)
            p=base.enter(lab)
            lab.send("time set day")
            _move(lab,"3.5 71 6.5")
            time.sleep(.6)
            p.command("partner on")
            p.wait("右键查看伙伴手册",8)
            p.command("partner role 1")
            p.wait("巡灯向导")
            initial=_single(lab,"qd_private_companion")
            p.command("partner role 2")
            p.wait("旅店学徒")
            speaker=_single(lab,"qd_private_companion")
            assert initial!=speaker,"voice upgrade must retire the former lease"
            print("PASS changed role, rebound actual speaker",flush=True)
            p.command("partner name 萤草")
            p.wait("萤草 · 旅店学徒")
            p.say("萤草，你是做什么的？")
            p.wait("一本没写完的食谱")
            base.test(lab,"qdvoice status","active=0 submitted=0 .*failed=0 .*capture=false")
            print("PASS named local text, no auto-consent",flush=True)
            time.sleep(2)
            if home:
                speak(lab,p,cp,udp,speaker,home)
            p.command("partner off")
            p.wait("已暂停伙伴随行")
            base.test(lab,"execute if entity @e[tag=qd_private_companion]","Test failed")
            p.check()
            p.close()
            lab.peers.remove(p)
            base.test(lab,"list","There are 0 of a max",12)
    finally:
        base.assert_clean(lab)
    assert b"/ERROR]" not in (lab.home/"logs/latest.log").read_bytes()
    print("PASS no fixture credentials in log, no leftover partner",flush=True)


if __name__=="__main__":
    if not __debug__:
        raise RuntimeError("Tests require assertions enabled")
    home=os.environ.get("QIDENG_LOCAL_SPEECH")
    with tempfile.TemporaryDirectory() as tmp:
        run(base.options(),Path(tmp),Path(home).resolve(strict=True) if home else None)
