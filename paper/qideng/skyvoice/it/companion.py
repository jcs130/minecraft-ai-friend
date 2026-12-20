"""Consume the public APIs on a disposable server with an optional local, receive-only SVC peer."""
import base64
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import zipfile

import tea_voice as tea
from tea_voice import base, build, HERE
from life_check import _single, _move, _position


def probe(folder, plugins, cp):
    dest = folder / "probe"
    dest.mkdir()
    classpath = os.pathsep.join([cp, str(plugins / "qideng-residents.jar"), str(plugins / "qideng-voice.jar")])
    subprocess.run([build.jdk("javac"), "-proc:none", "--release", "25", "-encoding", "UTF-8",
                    "-cp", classpath, "-d", dest, HERE / "BindingProbe.java"], check=True)
    # Test-only identity for the binding provider. It must never go in the distributable.
    with zipfile.ZipFile(plugins / "test-only-binding.jar", "w") as jar:
        jar.writestr("plugin.yml", "name: QidengAgents\nversion: '0.0.0-test'\napi-version: '26.3'\n"
                     "main: city.qideng.lab.BindingProbe\ndepend: [QidengVoice,QidengResidents]\ncommands:\n  bindprobe: {}\n")
        for file in dest.rglob("*.class"):
            jar.write(file, file.relative_to(dest).as_posix())


def test(lab, action):
    base.test(lab, "bindprobe " + action, "BINDING pass=" + action)
    print("PASS binding", action, flush=True)


def listen(lab, p, udp, cp, speech):
    speaker = _single(lab, "qd_binding_lab")
    cmd = [build.jdk("java"), "-XX:ActiveProcessorCount=2", "-Xmx192m", "-cp", cp,
           "TeaPeer", str(udp), str(speaker)]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=lab.home.parent) as proc:
        def write(value):
            proc.stdin.write(value + b"\n")
            proc.stdin.flush()
        try:
            write(tea.request_session(p, udp))
            assert proc.stdout.readline().strip() == b"CONNECTED"
            tea.payload(p, "voicechat:update_state", b"\x00")
            time.sleep(.5)
            write(b"listen")
            test(lab, "silent")
            p.command("qdvoice on")
            p.wait("已绑定伙伴的私人语音")
            p.wait("QDVOICE state=READY")
            test(lab, "guard")
            test(lab, "cancel")
            time.sleep(.5)
            base.test(lab, "qdvoice status", "active=0 submitted=0 .*failed=0 .*capture=false")
            for count, action in enumerate(("play", "again"), start=1):
                if count == 2:
                    write(b"again")
                test(lab, action)
                message = proc.stdout.readline().strip()
                if not re.fullmatch(rb"RECEIVED entity=true frames=\d+ peak=\d+ flushed=true", message):
                    raise RuntimeError("No complete entity-bound sound")
                print("PASS companion", message.decode(), flush=True)
                sound = proc.stdout.readline().strip()
                print(base.test(lab, "qdvoice status", f"active=0 submitted={count} .*failed=0 .*capture=false"))
            p.command("qdvoice off")
            p.wait("state=OPT_OUT")
            test(lab, "silent")
            write(b"stop")
            assert proc.wait(8) == 0
        finally:
            if proc.poll() is None:
                proc.kill()
    heard = base64.b64decode(tea.offline(speech, "asr", sound), validate=True).decode()
    assert re.search("我们|渡口|沿着|灯河", heard), "local recognition did not match the fixture"
    print("PASS recognized received voice locally without microphone input", flush=True)


def replay(args, folder, speech):
    lab, udp = base.setup(args)
    plugins = lab.home / "plugins"
    for pattern in ("_remote.repositories", "*.lastUpdated", "resolver-status.properties"):
        for marker in (lab.home / "libraries").rglob(pattern):
            marker.unlink()
    sky = build.build("cloud", args.cache)
    bridge = build.build("skyvoice", args.cache, [sky, plugins / "qideng-voice.jar"])
    for file in (sky, bridge):
        shutil.copy2(file, plugins)
    if speech:
        if not (speech / "tts/qiandeng.local.json").is_file():
            raise ValueError("This test expects the offline Qiandeng cast")
        paths = ["tts.cast=qiandeng"]
        for mode in ("asr", "tts"):
            paths.extend([f"{mode}.python={tea.runtime(speech, mode).as_posix()}",
                          f"{mode}.home={(speech / mode).as_posix()}"])
        config = plugins / "QidengSkyVoice/local.properties"
        config.parent.mkdir()
        config.write_text("\n".join(paths) + "\n", "utf-8")
    cp = tea.compile_peer(folder, plugins / base.voice.SVC_NAME, args.cache)
    probe(folder, plugins, cp)
    try:
        with lab.run():
            base.voice.check_udp(lab.proc.pid, udp)
            p = base.enter(lab)
            lab.send("time set day")
            _move(lab, "3.5 71 6.5")
            _position(lab, 5)
            test(lab, "setup")
            _move(lab, "14.5 71 0.5")
            test(lab, "far")
            _move(lab, "3.5 71 6.5")
            test(lab, "near")
            p.wait("木槿　初次见面")
            test(lab, "delivered")
            test(lab, "silent")
            if speech:
                listen(lab, p, udp, cp, speech)
            p.check()
            p.close()
            lab.peers.remove(p)
            base.test(lab, "list", "There are 0 of a max", 12)
    finally:
        base.assert_clean(lab)
    assert b"/ERROR]" not in (lab.home / "logs/latest.log").read_bytes()
    print("PASS API fixture only, no real partner or player data", flush=True)


if __name__ == "__main__":
    local = os.getenv("QIDENG_LOCAL_SPEECH")
    with tempfile.TemporaryDirectory() as tmp:
        replay(base.options(), Path(tmp), Path(local).resolve(strict=True) if local else None)
