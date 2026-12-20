"""Loopback-only test runner. Each run owns a new world, stdin pipe and port."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import queue
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time

from client import Client

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(errors="backslashreplace")

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from build import ROOT, build, jdk, prepare


def options(*, interruption=False):
    parser = argparse.ArgumentParser()
    parser.add_argument("--accept-eula", action="store_true", required=True,
                        help="I agree to https://aka.ms/MinecraftEULA for this server")
    parser.add_argument("--cache", type=Path, default=ROOT / ".lab")
    if interruption:
        parser.add_argument("--abrupt", action="store_true",
                            help="terminate only this disposable child at each injected pause")
    args = parser.parse_args()
    args.cache = args.cache.resolve()
    return args


class Lab:
    def __init__(self, args, extra=()):
        if not args.accept_eula:
            raise ValueError("requires Minecraft EULA acceptance")
        paper, vanilla = prepare(args.cache)
        plugins = [build("core", args.cache), *extra]
        self.home = Path(tempfile.mkdtemp(prefix="qd-", dir=args.cache))
        (self.home / ".gitignore").write_text("*\n", "ascii")
        print("local test directory", self.home, flush=True)
        (self.home / "cache").mkdir()
        (self.home / "plugins").mkdir()
        shutil.copy(paper, self.home / "paper.jar")
        shutil.copy(vanilla, self.home / "cache" / vanilla.name)
        for jar in plugins:
            shutil.copy(jar, self.home / "plugins")
        (self.home / "eula.txt").write_text("eula=true\n", "ascii")
        names = ("QdTea", "QdOther", "QdGrowth", "QdVoice", "QdNear", "QdFar", "QdMute", "QdCity")
        (self.home / "whitelist.json").write_text(json.dumps([
            {"uuid": str(Client(0, name).uuid), "name": name} for name in names
        ]), "ascii")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        (self.home / "server.properties").write_text(f"""server-ip=127.0.0.1
server-port={self.port}
online-mode=false
white-list=true
enforce-secure-profile=false
enable-rcon=false
enable-query=false
enable-jmx-monitoring=false
management-server-enabled=false
enable-command-block=false
pause-when-empty-seconds=-1
max-players=8
spawn-protection=0
view-distance=4
simulation-distance=4
level-name=lab
level-type=minecraft:flat
generator-settings={{"biome":"minecraft:plains","layers":[{{"block":"minecraft:bedrock","height":1}},{{"block":"minecraft:dirt","height":2}},{{"block":"minecraft:grass_block","height":1}}]}}
level-seed=2603277
generate-structures=false
difficulty=peaceful
""", "ascii")
        self.peers = []

    @contextlib.contextmanager
    def run(self):
        self.interrupted = False
        self.events = queue.Queue()
        env = {k: v for k, v in os.environ.items()
               if not k.upper().startswith(("QIDENG_", "QD_", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS"))}
        # Keep SQLite JNI cleanup in this disposable instance, including when two labs start together.
        temp = self.home / "tmp"
        temp.mkdir(exist_ok=True)
        self.proc = subprocess.Popen(
            [jdk("java"), "-Xms512m", "-Xmx2048m", "-XX:ActiveProcessorCount=3",
             "-Djava.io.tmpdir=" + str(temp.resolve()),
             "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8",
             "-Duser.language=en", "-Dqideng.lab=true",
             "-Dterminal.jline=false", "-Dterminal.ansi=false",
             "-jar", "paper.jar", "--nogui"],
            cwd=self.home, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env,
            stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")

        def read():
            for line in self.proc.stdout:
                if any(x in line for x in ("QD ", "Qideng", "ERROR", "Exception", "Done (", "P2 ", "P3 ", "P4 ")):
                    print(line.strip(), flush=True)
                self.events.put(line.strip())
            self.events.put(None)

        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        try:
            self.wait(r"Done \(", 180)
            yield self
        finally:
            for peer in self.peers:
                peer.close()
            self.peers.clear()
            if self.proc.poll() is None:
                self.send("stop")
            try:
                code = self.proc.wait(90)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
                raise
            reader.join(5)
            if code and not self.interrupted:
                raise RuntimeError(f"Paper exited {code} in {self.home}")

    def send(self, line):
        self.proc.stdin.write(line + "\n")
        self.proc.stdin.flush()

    def wait(self, pattern, seconds=20):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            try:
                line = self.events.get(timeout=max(.1, end - time.monotonic()))
            except queue.Empty:
                break
            if line is None:
                raise RuntimeError(f"server exited waiting for {pattern}")
            if re.search(pattern, line):
                return line
        raise TimeoutError(pattern)

    def join(self, name="QdTea"):
        peer = Client(self.port, name).start()
        self.peers.append(peer)
        self.send("list")
        self.wait("players online.*" + name)
        return peer


if __name__ == "__main__":
    lab = Lab(options())
    for i in range(2):
        with lab.run():
            player = lab.join()
            player.command("qd status")
            lab.wait("issued server command: /qd status")
            lab.send("qd status")
            lab.wait(r"QD version=\S+ tasks=1 active=0")
            player.check()
        lab.wait(r"closed QD version=\S+ tasks=0 active=0")
        print("PASS loopback login, command and lifecycle", i + 1)
