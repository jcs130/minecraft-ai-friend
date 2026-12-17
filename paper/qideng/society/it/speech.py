"""Real loopback SVC, opt-in local recognition, model and private entity sound, using a synthetic voice."""
import base64
import array
from difflib import SequenceMatcher
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as test
from village import yard, ROOT, _single, _move, _settled, _position
sys.path.insert(0,str(ROOT / "skyvoice/it"))
import tea_voice as tea
import sky_check as sky

STREET="--street" in sys.argv
if STREET: sys.argv.remove("--street")
NEARBY="--nearby" in sys.argv
if NEARBY: sys.argv.remove("--nearby")
DIRECT="--direct" in sys.argv
if DIRECT: sys.argv.remove("--direct")
CLICK="--click" in sys.argv
if CLICK:
    sys.argv.remove("--click")
    if "--island" in sys.argv or "--chapter" in sys.argv:
        raise ValueError("Use --click on the ground alone")
CHAPTER="--chapter" in sys.argv
if CHAPTER:
    sys.argv.remove("--chapter")
ISLAND="--island" in sys.argv
if ISLAND:
    sys.argv.remove("--island")
ACTOR="苏璃" if ISLAND else "木槿"
MEMORY="苏璃" if ISLAND else "r01"
TAIL="松饼|茶|蓝色|桂花|篮|香|杯|风|甜" if ISLAND else "薄荷|船|药|夜航|蓝色|香"

INTERRUPT="--interrupt" in sys.argv
if INTERRUPT:
    sys.argv.remove("--interrupt")
    if test.LOCAL:
        raise SystemExit("Use the deterministic long biography without --local-model for --interrupt")


class Caption:
    """Compare the current synthetic response to its own subtitle without keeping the dialogue."""
    def __init__(self, require=""):
        self.require = require
        self.text = ""

    def search(self, frame):
        marker="【苏璃】" if ISLAND else "木槿　"
        if marker not in frame or self.require not in frame or (ISLAND and "/sky tea" not in frame):
            return False
        # The public line “闻潮 对 木槿　…” has the same suffix as a private label.
        # It is a subtitle only, so it cannot be the entity audio being checked.
        if not ISLAND and ("〔镇邮〕" in frame or " 对 木槿　" in frame or " 致 木槿　" in frame):
            return False
        body=frame.split(marker,1)[1].split("〔",1)[0]
        self.text = "".join(re.findall("[一-鿿]", body))
        return bool(self.text)

    def compare(self, transcribed):
        actual = "".join(re.findall("[一-鿿]", transcribed))
        similarity = SequenceMatcher(None, self.text, actual, autojunk=False).ratio()
        print("synthetic caption and received audio", len(self.text), len(actual), round(similarity, 3),
              "story marker", bool(re.search(TAIL, self.text)), flush=True)
        assert similarity >= .55, "recovered audio did not match the actual caption"


def transcription_windows(samples):
    """Prefer a nearby pause to splitting a syllable. Every 20 ms packet is used once."""
    if not samples or len(samples)%960:
        raise ValueError("expected whole mono SVC frames")
    total=len(samples)//960
    count=(total+299)//300
    start=0
    for remaining in range(count-1,0,-1):
        center=start+(total-start)//(remaining+1)
        lo=max(start+1,center-50,total-remaining*300)
        hi=min(start+300,center+50,total-remaining)
        def energy(i):
            audio=samples[(i-2)*960:(i+2)*960]
            return sum(x*x for x in audio),abs(i-center)
        end=min(range(lo,hi+1),key=energy)
        yield start,end
        start=end
    yield start,total


def transcribe(home, encoded):
    # Preserve the microphone's six-second limit. Test longer *outgoing* replies in 20 ms frame groups.
    raw=base64.b64decode(encoded,validate=True)
    assert len(raw)%1920==0
    samples=array.array("h",raw)
    if sys.byteorder!="little":
        samples.byteswap()
    clipped=samples.count(32767)+samples.count(-32768)
    print("SVC decoded peak",max(max(samples),-min(samples)),"saturated",clipped,"of",len(samples),flush=True)
    assert clipped==0, "decoded synthetic speech reached the PCM limit"
    parts=[]
    for start,end in transcription_windows(samples):
        response=tea.offline(home,"asr",base64.b64encode(raw[start*1920:end*1920]))
        parts.append(base64.b64decode(response,validate=True).decode())
    return "".join(parts)


def run(args, folder, home):
    for line in (ROOT / "cloud/speech/models.sha256").read_text("utf-8").splitlines():
        digest, name = line.split(maxsplit=1)
        assert hashlib.sha256((home / name).read_bytes()).hexdigest() == digest
    assert (home / "tts/qiandeng.local.json").is_file()
    story="茶馆" if ISLAND else "薄荷"
    words = "你好，我喜欢蓝色，请你说说"+story+"的故事。"
    question = tea.offline(home, "tts", b"mia " + base64.b64encode(words.encode()))
    decoded = base64.b64decode(tea.offline(home, "asr", question), validate=True).decode()
    assert "蓝色" in decoded and story in decoded, "unexpected synthetic input"
    follow = tea.offline(home, "tts", b"mia " + base64.b64encode("请问你还记得我喜欢什么颜色吗？".encode()))
    lab, udp = test.prepare(args, test.LOCAL)
    plugins = lab.home / "plugins"
    if DIRECT or NEARBY or STREET:
        (plugins/"QidengVoice/config.yml").unlink()
    cp = tea.compile_peer(folder, plugins / yard.base.voice.SVC_NAME, args.cache)
    paths = []
    for mode in ("asr", "tts"):
        paths.extend([f"{mode}.python={tea.runtime(home, mode).as_posix()}", f"{mode}.home={(home / mode).as_posix()}"])
    paths.append("tts.cast=qiandeng")
    config = plugins / "QidengSkyVoice/local.properties"
    config.parent.mkdir()
    config.write_text("\n".join(paths) + "\n", "utf-8")
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            def processes(asr, tts):
                deadline = time.monotonic() + 3
                while time.monotonic() < deadline:
                    status = yard.send(lab, "skyvoice status", "SKYVOICE local=true")
                    if f"asr={asr} tts={tts} pending=0" in status:
                        return
                    time.sleep(.08)
                raise AssertionError("unexpected speech process state")
            processes("false", "false")
            p, view = test.enter(lab)
            lab.send("weather clear")
            lab.send("time set 1000")
            if ISLAND:
                with sky._observe(lab,p) as (wire,_):
                    wire.arrive(lab,None,sky.HOME,sky.DEPARTURE)
                    wire.arrive(lab,"sky",sky.SKY,sky.BRIDGE,yaw=180)
                    sky._warp(lab,wire,13,"苏璃",(-9.5,97.,29.5))
                    who=tea.speaker_uuid(lab,wire)
                    assert test.stats(lab)["island"]==6
                print("PASS verified the tea house speaker on the guest's client",flush=True)
            else:
                _move(lab, "4.5 71 7.5 180 0")
                _settled(lab, 0, False)
                if not (DIRECT or NEARBY or STREET): _position(lab, 5)
                who = _single(lab, "qd_resident_r01")
                view.check_face(who, "r01", False)
                yard.send(lab, "execute at @e[tag=qd_resident_r01,limit=1] run tp QdCity ~ ~ ~1.6 180 0" if DIRECT or NEARBY or STREET else "tp QdCity 4.5 71 7.5 facing entity @e[tag=qd_resident_r01,limit=1] eyes",
                          "Teleported QdCity")
            if STREET:
                # Leave the market before joining SVC. Come back and linger by the same moving body.
                yard.send(lab,"tp QdCity 0.5 71 23.5 180 0","Teleported QdCity")
                time.sleep(1.5)
            cmd = [tea.build.jdk("java"), "-XX:ActiveProcessorCount=2", "-Xmx192m", "-cp", cp,
                   "TeaPeer", str(udp), str(who)]
            with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=folder) as peer:
                def write(raw):
                    peer.stdin.write(raw + b"\n")
                    peer.stdin.flush()
                try:
                    write(tea.request_session(p, udp))
                    assert peer.stdout.readline().strip() == b"CONNECTED"
                    tea.payload(p, "voicechat:update_state", b"\0")
                    time.sleep(.6)
                    processes("false", "false")
                    if STREET:
                        write(b"listen")
                        for _ in range(8):
                            yard.send(lab,"execute at @e[tag=qd_resident_r01,limit=1] run tp QdCity ~ ~ ~1.3 180 0","Teleported QdCity")
                            time.sleep(.95)
                        greeting=peer.stdout.readline().strip()
                        assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true",greeting),greeting
                        audio=peer.stdout.readline().strip()
                        assert "薄荷" in transcribe(home,audio)
                        yard.send(lab,"qdvoice status","submitted=1 .*failed=0 .*private=0")
                        # Plain speech, outside the market. There is no NPC to answer it.
                        p.command("partner pause")
                        yard.send(lab,"tp QdCity 0.5 71 23.5 0 -60","Teleported QdCity")
                        time.sleep(1)
                        write(b"second "+question)
                        assert peer.stdout.readline().startswith(b"SENT frames=")
                        p.wait("语音识别",24)
                        yard.send(lab,"qdvoice status","submitted=1 .*failed=0 .*private=0")
                        p.command("qdvoice off")
                        print("PASS one contextual line before speaking and normal nearby captions",greeting.decode(),flush=True)
                        yard.detach(lab,p)
                        return
                    if NEARBY:
                        # No click, command or exact ray. Stand by one authenticated speaker.
                        yard.send(lab,"execute at @e[tag=qd_resident_r01,limit=1] run tp QdCity ~ ~ ~1.3 0 -50","Teleported QdCity")
                        time.sleep(.7)
                        yard.send(lab,"qdvoice status","submitted=0 .*capture=true .*private=0 focused=1")
                        write(question)
                        assert peer.stdout.readline().startswith(b"SENT frames=")
                        p.wait("语音识别",24)
                        caption=Caption()
                        p.wait(caption,24)
                        reply=peer.stdout.readline().strip()
                        assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true",reply),reply
                        audio=peer.stdout.readline().strip()
                        write(b"stop")
                        assert peer.wait(8)==0
                        p.command("qdvoice off")
                        time.sleep(.8)
                        print(yard.send(lab,"qdvoice status","submitted=1 .*failed=0 .*capture=false"),flush=True)
                        yard.detach(lab,p)
                        caption.compare(transcribe(home,audio))
                        print("PASS nearby off-axis, no click, own caption, resident and SVC reply",reply.decode(),flush=True)
                        return
                    if DIRECT:
                        # The synthetic client never issues an enable command.
                        yard.send(lab,"qdvoice status","submitted=0 .*capture=true .*private=0")
                        write(b"listen")
                        view.window.click(p,who,False)
                        p.wait("木槿　",5)
                        view.page("木槿 · 码头药师")
                        yard.send(lab,"qdvoice status","active=1 .*capture=true")
                        greeting=peer.stdout.readline().strip()
                        assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true",greeting),greeting
                        peer.stdout.readline()
                        print("PASS automatic private greeting",greeting.decode(),flush=True)
                        print(yard.send(lab,"qdvoice status","QDVOICE ready="),flush=True)
                        write(b"second "+question)
                        assert peer.stdout.readline().startswith(b"SENT frames=")
                        caption=Caption()
                        p.wait(caption,28)
                        print(yard.send(lab,"qdvoice status","QDVOICE ready="),flush=True)
                        reply=peer.stdout.readline().strip()
                        assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true",reply),reply
                        audio=peer.stdout.readline().strip()
                        write(b"stop")
                        assert peer.wait(8)==0
                        yard.send(lab,"tp QdCity 4.5 71 7.5 0 0","Teleported QdCity")
                        time.sleep(.6)
                        yard.send(lab,"qdvoice status","submitted=2 .*failed=0 .*private=0")
                        yard.detach(lab,p)
                        caption.compare(transcribe(home,audio))
                        print("PASS click, no commands, received greeting and reply, turn away stops",greeting.decode(),reply.decode(),flush=True)
                        return
                    if CLICK:
                        def story():
                            time.sleep(1.2)
                            view.window.click(p, who, False)
                            p.wait("木槿　",5)
                            dialog=view.page("木槿 · 码头药师")
                            assert "words" in str(dialog) and "说给木槿听" in str(dialog)
                            assert not view.window.offers.is_set()
                        story()
                        processes("false","false")
                        yard.send(lab,"qdvoice status","active=0 submitted=0 .*capture=false")
                    if CHAPTER:
                        key="suli" if ISLAND else "r01"
                        line="头一天去公会送茶，走到桥中央，茶就冷透了。风直往篮子里钻，我急得差点哭出来。" if ISLAND else \
                              "昨夜我又坐了趟送药的船。雾里一点灯也看不见，手一碰缆绳，倒摸着了一个老朋友。"
                        def story():
                            time.sleep(.5)
                            p.command("folk stories "+key)
                            page=view.page("听下去")
                            assert line in str(page["body"])
                        story()
                        processes("false","false")
                        yard.send(lab,"qdvoice status","active=0 submitted=0 .*capture=false")
                    p.command("qdvoice on")
                    p.wait("QDVOICE state=READY")
                    processes("false", "true")
                    yard.send(lab, "qdvoice status", "active=0 submitted=0 .*capture=false")
                    print("PASS SVC connected without starting workers, opt-in starts only TTS, no capture or audio", flush=True)
                    if CHAPTER or CLICK:
                        if CLICK:
                            key="r01"
                            line="我今天想把晾好的薄荷带给闻潮。"
                        write(b"listen")
                        story()
                        result=peer.stdout.readline().strip()
                        assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true",result),result
                        received=peer.stdout.readline().strip()
                        write(b"stop")
                        assert peer.wait(8)==0
                        yard.send(lab,"qdvoice status","active=0 submitted=1 .*failed=0 .*capture=false")
                        p.command("qdvoice off")
                        p.wait("state=OPT_OUT")
                        story()
                        yard.send(lab,"qdvoice status","active=0 submitted=1 .*failed=0 .*capture=false")
                        yard.detach(lab,p)
                        caption=Caption()
                        caption.text="".join(re.findall("[一-鿿]",line))
                        caption.compare(transcribe(home,received))
                        print("PASS",key,"click" if CLICK else "chapter","exact caption, one entity after opt-in only, microphone off",result.decode(),flush=True)
                        return
                    if INTERRUPT:
                        # With rules selected this asks for the full multi-phrase biography.
                        write(b"interrupt")
                        full=Caption()
                        test.cmd(p,"talk "+ACTOR+" 能讲一段你的故事吗",full)
                        assert len(full.text)>25
                        assert peer.stdout.readline().strip()==b"PLAYING"
                        p.command("qdvoice off")
                        p.wait("state=OPT_OUT")
                        write(b"revoked")
                        quiet=peer.stdout.readline().strip()
                        assert re.fullmatch(rb"QUIET frames=\d+",quiet),quiet
                        assert peer.wait(10)==0
                        yard.send(lab,"qdvoice status","active=0 submitted=1 stopped=1 failed=0 .*capture=false .*clauses=1")
                        print("PASS early opt-out prevented a prefetched second phrase",quiet.decode(),flush=True)
                        yard.detach(lab,p)
                        yard.send(lab,"save-all flush","Saved the game",40)
                        return
                    p.command("qdvoice talk")
                    p.wait("已同意本次浮岛私聊" if ISLAND else "已同意本次居民私聊")
                    p.wait("talk=true")
                    processes("true", "true")
                    yard.send(lab, "qdvoice status", "capture=true")
                    print("PASS private resident voice explicitly enabled with verified listener", flush=True)
                    time.sleep(.85)
                    write(question)
                    sent = peer.stdout.readline().strip()
                    assert re.fullmatch(rb"SENT frames=\d+", sent)
                    print("PASS", sent.decode(), flush=True)
                    caption = Caption()
                    p.wait(caption, 28)
                    reply = peer.stdout.readline().strip()
                    assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true", reply), reply
                    print("PASS", reply.decode(), flush=True)
                    audio = peer.stdout.readline().strip()
                    test.cmd(p, "memory "+MEMORY, "对方喜欢蓝色" if ISLAND else re.compile("上回聊到薄荷.*对方喜欢蓝色"))
                    print(yard.send(lab, "qdvoice status", "submitted=1 .*failed=0 .*capture=true"), flush=True)
                    write(b"second " + follow)
                    assert re.fullmatch(rb"SENT frames=\d+", peer.stdout.readline().strip())
                    answer = Caption("蓝色")
                    p.wait(answer, 26)
                    again = peer.stdout.readline().strip()
                    assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true", again), again
                    second = peer.stdout.readline().strip()
                    print("PASS second", again.decode(), flush=True)
                    p.command("qdvoice stop")
                    p.wait("talk=false")
                    print(yard.send(lab, "qdvoice status", "active=0 submitted=2 .*failed=0 .*capture=false"), flush=True)
                    p.command("qdvoice off")
                    p.wait("state=OPT_OUT")
                    write(b"stop")
                    assert peer.wait(8) == 0
                finally:
                    if peer.poll() is None:
                        peer.kill()
            test.cmd(p, "memory "+MEMORY, "对方喜欢蓝色")
            status = test.stats(lab)
            if ISLAND:
                assert status["islandTurns"]==2 and (not test.LOCAL or status["islandLocal"]==2)
            else:
                assert status["private"] == 2 and (not test.LOCAL or status["local"] >= 2)
            yard.detach(lab,p)
            yard.send(lab,"save-all flush","Saved the game",40)
    finally:
        yard.base.assert_clean(lab)
    result = transcribe(home, audio)
    caption.compare(result)
    confirmed = transcribe(home, second)
    answer.compare(confirmed)
    assert re.search(TAIL, result), "unexpected local ASR after playback"
    assert "蓝" in confirmed
    print("PASS synthetic ASR, model turn, per-actor local cast, received Mandarin and opt out", flush=True)


if __name__ == "__main__":
    if not ISLAND:
        probe=Caption()
        assert not probe.search("闻潮 对 木槿　我在等你。")
        assert not probe.search("〔镇邮〕闻潮 致 木槿　我在等你。")
        assert probe.search("木槿　你喜欢蓝色。") and probe.text=="你喜欢蓝色"
        print("PASS private captions distinguished from public conversation and mail",flush=True)
    args = yard.base.options()
    home = Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=args.cache) as tmp:
        run(args, Path(tmp), home)
