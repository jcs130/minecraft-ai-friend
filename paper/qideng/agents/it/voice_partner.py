"""Private partner SVC in an isolated world. --input uses scripted PCM. --dialogue opts into local Qwen. --cormy opts into local HQ."""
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


DIALOGUE="--dialogue" in sys.argv
INPUT="--input" in sys.argv or DIALOGUE
HQ="--cormy" in sys.argv
for opt in ("--input","--cormy","--dialogue"):
    if opt in sys.argv:sys.argv.remove(opt)

def speak(lab,p,cp,udp,speaker,home,question,preset=None):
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
            if not INPUT:write(b"listen")
            p.command("qdvoice on")
            p.wait("已绑定伙伴的私人语音")
            p.wait("QDVOICE state=READY")
            if INPUT:
                p.command("qdvoice talk")
                p.wait("已同意本次居民私聊")
                p.wait("talk=true")
                time.sleep(1)
                write(question)
                assert re.fullmatch(rb"SENT frames=\d+",peer.stdout.readline().strip())
                p.wait("〔伙伴〕" if DIALOGUE else "我先核对要用的材料",18)
            elif preset:
                p.say(preset[0]+"，你好")
                p.wait(preset[1])
            else:
                p.say("萤草，你是做什么的？")
                p.wait("一本没写完的食谱")
            info=peer.stdout.readline().strip()
            assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true",info), "missing SVC samples"
            sound=peer.stdout.readline().strip()
            print("PASS partner",info.decode(),flush=True)
            base.test(lab,"qdvoice status",f"active=0 submitted=1 .*failed=0 .*capture={str(INPUT).lower()}")
            if preset:
                line=base.test(lab,"skyvoice","partner=cormy matched=71 rendered=0 cached=1 fallback=0 errors=0 greetings=[1-9]")
                print("PASS fixed private greeting",line.split("partner=")[-1],flush=True)
            elif HQ:
                line=base.test(lab,"skyvoice","partner=cormy matched=71 rendered=[1-9].*errors=0")
                print("PASS",line.split("partner=")[-1],flush=True)
            p.command("qdvoice off")
            p.wait("state=OPT_OUT")
            write(b"stop")
            assert peer.wait(8)==0
        finally:
            if peer.poll() is None:
                peer.kill()
    sys.path.insert(0,str(ROOT/"society/it"))
    from speech import transcribe
    text=transcribe(home,sound)
    if preset:
        pieces=re.findall(r"(?=([一-鿿]{2}))",preset[1])
        assert pieces and any(part in text for part in pieces),"unexpected local recognition"
    elif DIALOGUE:
        assert len(re.findall("[一-鿿]",text))>=3,"no recognizable model speech"
        base.test(lab,"folk","model=loopback .*companion=[1-9]")
        print("PASS real deferred model reply and intelligible private SVC",flush=True)
    else:assert re.search("核对|材料" if INPUT else "食谱|客人|口味|写完",text),"unexpected local recognition"
    print("PASS offline recognition of personal reply", "input" if INPUT else "listen",flush=True)


def run(args,folder,home):
    if (INPUT or HQ) and home is None:raise ValueError("local speech required")
    question=None
    if INPUT:
        words="伙伴，你觉得今天的风像什么？" if DIALOGUE else "伙伴，请帮我做一份面包。"
        question=tea.offline(home,"tts",b"mia "+base64.b64encode(words.encode()))
        decoded=base64.b64decode(tea.offline(home,"asr",question),validate=True).decode()
        assert "伙伴" in decoded and ("今天" if DIALOGUE else "面包") in decoded,decoded
        print("PASS synthetic spoken address and request",flush=True)
    if DIALOGUE:
        sys.path.insert(0,str(ROOT/"society/it"))
        import village as t
        lab,udp=t.prepare(args,local=True)
        plugins=lab.home/"plugins"
    else:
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
        if HQ:(cfg.parent/"partner.properties").write_text("backend=cormy\n","ascii")
        cfg.write_text("\n".join(paths)+"\n","utf-8")
    cp=tea.compile_peer(folder,plugins/base.voice.SVC_NAME,args.cache)
    try:
        with lab.run():
            base.voice.check_udp(lab.proc.pid,udp)
            p=base.enter(lab)
            lab.send("time set day")
            _move(lab,"3.5 71 6.5")
            # First sighting may still be behind a wall near the old spawn. Recall does not grant a partner.
            end=time.monotonic()+13
            while True:
                time.sleep(.7)
                p.command("partner status")
                try:
                    p.wait("已在身边",1.6)
                    break
                except TimeoutError:
                    if time.monotonic()>=end:raise AssertionError("no visible partner")
                    p.command("partner recall")
                    time.sleep(.8)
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
            speaker=_single(lab,"qd_private_companion")
            p.say("萤草，你是做什么的？")
            p.wait("一本没写完的食谱")
            base.test(lab,"qdvoice status","active=0 submitted=0 .*failed=0 .*capture=false")
            print("PASS named local text, no auto-consent",flush=True)
            time.sleep(2)
            if home:
                speak(lab,p,cp,udp,speaker,home,question)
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
