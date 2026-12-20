"""Disposable authenticated QdCity -> SVC -> local ASR -> NPC -> local TTS -> SVC.

Run explicitly from paper/qideng with JDK 25, the prepopulated offline test cache
and QIDENG_LOCAL_SPEECH set as in cloud/it.py. No server or audio input option.
    python -B skyvoice/it/tea_voice.py --accept-eula --cache .lab
"""
import base64
import hashlib
import os
from pathlib import Path
import queue
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import patch
import uuid
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(ROOT / "cloud"), str(ROOT / "commons"), str(ROOT)]
import build
import replay as base
import it as cloud
import sky_check
import lab as laboratory
from client import _string


def compile_peer(folder, svc, cache):
    """Use exactly the same pinned SVC, Paper and Mojang dependencies as the server."""
    if hashlib.sha256(svc.read_bytes()).hexdigest() != base.voice.SVC_SHA:
        raise RuntimeError("Unexpected SVC build")
    deps = folder / "client-lib"
    deps.mkdir()
    for archive in build.prepare(cache):
        with zipfile.ZipFile(archive) as jar:
            for name in sorted(jar.namelist()):
                if name.startswith("META-INF/libraries/") and name.endswith(".jar"):
                    target = deps / Path(name).name
                    if not target.exists():
                        target.write_bytes(jar.read(name))
    cp = os.pathsep.join(map(str, (deps, svc, deps / "*")))
    subprocess.run([build.jdk("javac"), "-proc:none", "--release", "25", "-encoding", "UTF-8",
                    "-cp", cp, "-d", deps, HERE / "TeaPeer.java"], cwd=folder, check=True)
    subprocess.run([build.jdk("java"), "-cp", cp, "TeaPeer"], cwd=folder, check=True)
    return cp


def runtime(home, mode):
    return home / (mode + "-env") / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def offline(home, mode, data):
    worker = "tts-qiandeng" if mode == "tts" and (home / "tts/qiandeng.local.json").is_file() else mode
    cmd = [runtime(home, mode), "-I", "-B", ROOT / "cloud/speech/server.py", worker, home / mode]
    proc = subprocess.run(cmd, input=data + b"\n", stdout=subprocess.PIPE, timeout=30, check=True)
    response = proc.stdout.strip()
    if not response or response == b"-":
        raise RuntimeError("Offline fixture failed")
    return response


def payload(player, channel, data):
    player._guard()  # Only the authenticated peer's own live Lab socket.
    player._send(0x16, _string(channel) + data)


def request_session(player, udp):
    # MC protocol 777 custom payload. Keep the server's response in memory only.
    answer = queue.Queue(1)
    original = player._receive
    secret_channel = _string("voicechat:secret")

    def receive(ident, buf):
        if player.phase == "play" and ident == 0x18:
            frame = buf.getvalue()[buf.tell():]
            if frame.startswith(secret_channel):
                answer.put_nowait(frame[len(secret_channel):])
        return original(ident, buf)

    with patch.object(player, "_receive", receive):
        payload(player, "minecraft:register", b"voicechat:secret\0voicechat:state\0voicechat:states\0"
                b"voicechat:request_secret\0voicechat:update_state")
        payload(player, "voicechat:request_secret", struct.pack(">i", 20))
        try:
            response = answer.get(timeout=8)
        except queue.Empty:
            player.check()
            raise RuntimeError("No SVC handshake for lab player") from None
    if len(response) < 36 or response[16:36] != struct.pack(">i", udp) + player.uuid.bytes:
        raise RuntimeError("Unexpected SVC player or port")
    return base64.b64encode(response)


def converse(lab, udp, player, npc, question, cp, home):
    cmd = [build.jdk("java"), "-XX:ActiveProcessorCount=2", "-Xmx192m", "-cp", cp,
           "TeaPeer", str(udp), str(npc)]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=lab.home.parent) as proc:
        def write(data):
            proc.stdin.write(data + b"\n")
            proc.stdin.flush()

        try:
            write(request_session(player, udp))
            if proc.stdout.readline().strip() != b"CONNECTED":
                raise RuntimeError("SVC connection rejected")
            payload(player, "voicechat:update_state", b"\x00")
            print("PASS SVC 2.6.25 compatibility 20 authentication and connection ACK", flush=True)
            time.sleep(.4)
            player.command("qdvoice on")
            player.wait("本次会话只听居民")
            player.wait("QDVOICE state=READY")
            player.command("qdvoice talk")
            player.wait("已同意本次浮岛私聊")
            player.wait("talk=true")
            base.test(lab, "qdvoice status", "capture=true")
            print("PASS explicit consent in tea house", flush=True)

            time.sleep(1)
            write(question)
            sent = proc.stdout.readline().strip()
            if not re.fullmatch(rb"SENT frames=\d+", sent):
                raise RuntimeError("Microphone sender failed")
            print("PASS", sent.decode(), "20ms/Opus synthetic question", flush=True)
            player.wait(re.compile(r"(?s)(?=.*【苏璃】)(?=.*/sky commissions)"), 20)
            print("PASS private subtitle from 苏璃 with commission action", flush=True)
            reply = proc.stdout.readline().strip()
            if not re.fullmatch(rb"RECEIVED entity=true frames=\d+ peak=\d+ flushed=true", reply):
                raise RuntimeError("Missing complete SVC entity feedback")
            print("PASS", reply.decode(), flush=True)
            sound = proc.stdout.readline().strip()
            player.command("qdvoice stop")
            player.wait("talk=false")
            print(base.test(lab, "qdvoice status",
                            "QDVOICE ready=true .*active=0 submitted=1 .*failed=0 .*capture=false", 8))
            cast = "qiandeng" if (home / "tts/qiandeng.local.json").is_file() else "builtin"
            base.test(lab, "skyvoice status", f"SKYVOICE local=true asr=true tts=true pending=0 text=true cast={cast}")
            player.command("qdvoice off")
            player.wait("state=OPT_OUT")
            player.check()
            write(b"stop")
            if proc.wait(7) != 0:
                raise RuntimeError("SVC client failed")
        finally:
            if proc.poll() is None:
                proc.kill()
    text = base64.b64decode(offline(home, "asr", sound), validate=True).decode()
    if not re.search("[\u4e00-\u9fff]", text):
        raise AssertionError("No Mandarin in decoded NPC audio")
    print("PASS local transcription of returned NPC speech", len(text), "characters", flush=True)


def speaker_uuid(lab, wire):
    selector = "@e[type=minecraft:mannequin,tag=qd_sky_landmark,distance=..4,sort=nearest,limit=1]"
    line = base.test(lab, "execute at QdCity run data get entity " + selector + " UUID",
                     r"has the following entity data: \[I;")
    key = struct.pack(">4i", *map(int, re.search(r"\[I; (.*?)\]", line)[1].split(",")))
    for _ in range(100):
        if key in wire.entities:
            return uuid.UUID(bytes=key)
        time.sleep(.05)
    raise AssertionError("Tea house mannequin never spawned on the client")


def replay(args, folder, home):
    for row in (ROOT / "cloud/speech/models.sha256").read_text("utf-8").splitlines():
        digest, name = row.split(maxsplit=1)
        if hashlib.sha256((home / name).read_bytes()).hexdigest() != digest:
            raise RuntimeError("Unexpected model " + name)
    question = offline(home, "tts", b"mia " + base64.b64encode("请问今天有什么任务？".encode()))
    if "任务" not in base64.b64decode(offline(home, "asr", question), validate=True).decode():
        raise RuntimeError("Synthetic question check failed")
    print("PASS synthetic fixture recognized locally", flush=True)

    # Keep the Lab, including the short-lived account database, inside one cleanup scope.
    temp = SimpleNamespace(mkdtemp=lambda prefix, dir: tempfile.mkdtemp(prefix=prefix, dir=folder))
    with patch.object(laboratory, "tempfile", temp):
        lab, udp = base.setup(args)
    if lab.home.parent != folder or lab.port < 1024 or udp < 1024:
        raise RuntimeError("Unexpected lab location or ports")

    # Two offline caches may contain identical POMs fetched under different repository ids.
    # Ignore resolver metadata in the fresh lab copy only. Never edit the shared caches.
    for pattern in ("_remote.repositories", "*.lastUpdated", "resolver-status.properties"):
        for marker in (lab.home / "libraries").rglob(pattern):
            marker.unlink()

    plugins = lab.home / "plugins"
    sky = build.build("cloud", args.cache)
    bridge = build.build("skyvoice", args.cache, [sky, plugins / "qideng-voice.jar"])
    for jar in (sky, bridge):
        shutil.copy2(jar, plugins)
    paths = []
    for mode in ("asr", "tts"):
        paths.extend([f"{mode}.python={runtime(home, mode).as_posix()}", f"{mode}.home={(home / mode).as_posix()}"])
    config = plugins / "QidengSkyVoice/local.properties"
    if (home / "tts/qiandeng.local.json").is_file():
        paths.append("tts.cast=qiandeng")
        print("Testing local Qiandeng cast", flush=True)
    config.parent.mkdir()
    config.write_text("\n".join(paths) + "\n", "utf-8")
    cp = compile_peer(folder, plugins / base.voice.SVC_NAME, args.cache)

    # Isolate optional version checks in the child JVM. No system or remote host changes.
    localhost = folder / "localhost"
    localhost.write_text("127.0.0.1 localhost\n::1 localhost\n", "ascii")

    def launch(argv, **kwargs):
        if "-jar" not in argv or kwargs["cwd"] != lab.home:
            raise RuntimeError("Unexpected Lab command")
        return subprocess.Popen([argv[0], "-Djdk.net.hosts.file=" + str(localhost), *argv[1:]], **kwargs)

    runner = SimpleNamespace(Popen=launch, PIPE=subprocess.PIPE, STDOUT=subprocess.STDOUT,
                             TimeoutExpired=subprocess.TimeoutExpired)
    try:
        with patch.object(laboratory, "subprocess", runner), lab.run():
            base.voice.check_udp(lab.proc.pid, udp)
            cloud.check_ready(lab)
            base.test(lab, "skyvoice status", "SKYVOICE local=true asr=false tts=false pending=0")
            player = base.enter(lab)
            print("PASS pendingVoice=0 before authentication and normal login", flush=True)
            with sky_check._observe(lab, player) as (wire, _):
                wire.arrive(lab, None, sky_check.HOME, sky_check.DEPARTURE)
                wire.arrive(lab, "sky", sky_check.SKY, sky_check.BRIDGE, yaw=180)
                sky_check._warp(lab, wire, 13, "苏璃茶馆", (-9.5, 97., 29.5))
                converse(lab, udp, player, speaker_uuid(lab, wire), question, cp, home)
                wire.arrive(lab, "sky back", sky_check.HOME, sky_check.DEPARTURE)
            player.close()
            lab.peers.remove(player)
            base.test(lab, "list", "There are 0 of a max", 12)
    finally:
        base.assert_clean(lab)


if __name__ == "__main__":
    args = base.options()
    if not os.getenv("QIDENG_LOCAL_SPEECH"):
        raise SystemExit("Set QIDENG_LOCAL_SPEECH to the offline speech environment")
    home = Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    if not args.cache.is_dir():
        raise SystemExit("Provide a populated offline test cache")
    with tempfile.TemporaryDirectory(dir=args.cache, prefix="tea-voice-") as tmp:
        with patch("urllib.request.urlopen", side_effect=RuntimeError("Offline test cache incomplete")):
            replay(args, Path(tmp), home)
    print("PASS lab stopped, logs checked and disposable files removed")
