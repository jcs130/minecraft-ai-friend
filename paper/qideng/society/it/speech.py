"""Real loopback SVC, opt-in local recognition, model and private entity sound, using a synthetic voice."""
import base64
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
                    p.command("qdvoice on")
                    p.wait("QDVOICE state=READY")
                    yard.send(lab, "qdvoice status", "capture=false")
                    p.command("qdvoice talk")
                    p.wait("已同意本次居民私聊")
                    p.wait("talk=true")
                    yard.send(lab, "qdvoice status", "capture=true")
                    print("PASS private resident voice explicitly enabled with verified listener", flush=True)
                    time.sleep(.85)
                    write(question)
                    sent = peer.stdout.readline().strip()
                    assert re.fullmatch(rb"SENT frames=\d+", sent)
                    print("PASS", sent.decode(), flush=True)
                    p.wait("木槿　", 28)
                    reply = peer.stdout.readline().strip()
                    assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true", reply), reply
                    print("PASS", reply.decode(), flush=True)
                    audio = peer.stdout.readline().strip()
                    test.cmd(p, "memory r01", re.compile("上回聊到薄荷.*对方喜欢蓝色"))
                    print(yard.send(lab, "qdvoice status", "submitted=1 .*failed=0 .*capture=true"), flush=True)
                    write(b"second " + follow)
                    assert re.fullmatch(rb"SENT frames=\d+", peer.stdout.readline().strip())
                    p.wait(re.compile("(?s)(?=.*木槿)(?=.*蓝色)"), 26)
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
    result = base64.b64decode(tea.offline(home, "asr", audio), validate=True).decode()
    assert re.search("薄荷|船|药|夜航|蓝色|香", result), "unexpected local ASR after playback"
    assert "蓝" in base64.b64decode(tea.offline(home, "asr", second), validate=True).decode()
    print("PASS synthetic ASR, model turn, per-actor local cast, received Mandarin and opt out", flush=True)


if __name__ == "__main__":
    args = yard.base.options()
    home = Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=args.cache) as tmp:
        run(args, Path(tmp), home)
