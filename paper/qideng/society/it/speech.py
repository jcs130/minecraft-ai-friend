"""Real loopback SVC, opt-in local recognition, model and private entity sound, using a synthetic voice."""
import base64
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
        if "木槿　" not in frame or self.require not in frame:
            return False
        self.text = "".join(re.findall("[一-鿿]", frame.replace("木槿　", "")))
        return bool(self.text)

    def compare(self, transcribed):
        actual = "".join(re.findall("[一-鿿]", transcribed))
        similarity = SequenceMatcher(None, self.text, actual, autojunk=False).ratio()
        print("synthetic caption and received audio", len(self.text), len(actual), round(similarity, 3),
              "story marker", bool(re.search("薄荷|船|药|夜航|蓝色|香", self.text)), flush=True)
        assert similarity >= .55, "recovered audio did not match the actual caption"


def transcribe(home, encoded):
    # Preserve the microphone's six-second limit. Test longer *outgoing* replies in 20 ms frame groups.
    raw=base64.b64decode(encoded,validate=True)
    assert len(raw)%1920==0
    frames=len(raw)//1920
    batches=(frames+299)//300
    parts=[]
    for i in range(batches):
        start=frames*i//batches
        end=frames*(i+1)//batches
        response=tea.offline(home,"asr",base64.b64encode(raw[start*1920:end*1920]))
        parts.append(base64.b64decode(response,validate=True).decode())
    return "".join(parts)


def run(args, folder, home):
    for line in (ROOT / "cloud/speech/models.sha256").read_text("utf-8").splitlines():
        digest, name = line.split(maxsplit=1)
        assert hashlib.sha256((home / name).read_bytes()).hexdigest() == digest
    assert (home / "tts/qiandeng.local.json").is_file()
    words = "你好，我喜欢蓝色，请你说说薄荷的故事。"
    question = tea.offline(home, "tts", b"mia " + base64.b64encode(words.encode()))
    decoded = base64.b64decode(tea.offline(home, "asr", question), validate=True).decode()
    assert "蓝色" in decoded and "薄荷" in decoded, "unexpected synthetic input"
    follow = tea.offline(home, "tts", b"mia " + base64.b64encode("请问你还记得我喜欢什么颜色吗？".encode()))
    lab, udp = test.prepare(args, test.LOCAL)
    plugins = lab.home / "plugins"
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
            _move(lab, "4.5 71 7.5 180 0")
            _settled(lab, 0, False)
            _position(lab, 5)
            who = _single(lab, "qd_resident_r01")
            view.check_face(who, "r01", False)
            yard.send(lab, "tp QdCity 4.5 71 7.5 facing entity @e[tag=qd_resident_r01,limit=1] eyes",
                      "Teleported QdCity")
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
                    p.command("qdvoice on")
                    p.wait("QDVOICE state=READY")
                    processes("false", "true")
                    yard.send(lab, "qdvoice status", "active=0 submitted=0 .*capture=false")
                    print("PASS SVC connected without starting workers, opt-in starts only TTS, no capture or audio", flush=True)
                    if INTERRUPT:
                        # With rules selected this asks for the full multi-phrase biography.
                        write(b"interrupt")
                        full=Caption()
                        test.cmd(p,"talk 木槿 能讲一段你的故事吗",full)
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
                        return
                    p.command("qdvoice talk")
                    p.wait("已同意本次居民私聊")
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
                    test.cmd(p, "memory r01", re.compile("上回聊到薄荷.*对方喜欢蓝色"))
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
            test.cmd(p, "memory r01", "对方喜欢蓝色")
            status = test.stats(lab)
            assert status["private"] == 2 and (not test.LOCAL or status["local"] >= 2)
    finally:
        yard.base.assert_clean(lab)
    result = transcribe(home, audio)
    caption.compare(result)
    assert re.search("薄荷|船|药|夜航|蓝色|香", result), "unexpected local ASR after playback"
    confirmed = transcribe(home, second)
    answer.compare(confirmed)
    assert "蓝" in confirmed
    print("PASS synthetic ASR, model turn, per-actor local cast, received Mandarin and opt out", flush=True)


if __name__ == "__main__":
    args = yard.base.options()
    home = Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=args.cache) as tmp:
        run(args, Path(tmp), home)
