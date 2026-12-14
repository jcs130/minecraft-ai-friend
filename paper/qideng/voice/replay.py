"""Run on Windows or Linux. Never deploy this lab or use existing player identities."""
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "core/it"))
from lab import Client, Lab, build, options
from build import fetch

SVC_NAME = "voicechat-bukkit-2.6.25.jar"
SVC_URL = "https://cdn.modrinth.com/data/9eGKb6K1/versions/5OqsnSs7/" + SVC_NAME
SVC_SHA = "f39f2e840873aa08e0ccec733fdc824ed4c3b9282e027fd6f18a79006eebad20"


class Witness(Client):
    """Compare fixed synthetic markers, never persist packet contents."""
    expected = None

    def _receive(self, ident, buf):
        if self.phase == "play" and self.expected and self.expected in buf.getvalue():
            self.found.set()
        super()._receive(ident, buf)

    def expect(self, command, marker):
        self.found = threading.Event()
        self.expected = marker.encode()
        self.command(command)
        if not self.found.wait(6):
            self.check()
            raise TimeoutError(command)
        self.expected = None


def bindings(pid, port):
    if os.name == "nt":
        rows = subprocess.check_output(["netstat.exe", "-ano", "-p", "udp"]).decode(errors="replace")
        return [a.rsplit(":", 1)[0] for line in rows.splitlines()
                if len(parts := line.split()) == 4 and parts[0] == "UDP" and parts[-1] == str(pid)
                and (a := parts[1]).endswith(":" + str(port))]
    if sys.platform == "linux":
        found = []
        for file in (Path("/proc/net/udp"), Path("/proc/net/udp6")):
            if not file.exists():
                continue
            for row in file.read_text().splitlines()[1:]:
                addr, value = row.split()[1].split(":")
                if int(value, 16) == port:
                    found.append("127.0.0.1" if addr in ("0100007F", "0000000000000000FFFF00000100007F")
                                 else "unexpected")
        return found
    raise RuntimeError("UDP inspection requires Windows or Linux")


def check_udp(pid, port):
    for _ in range(30):
        addresses = bindings(pid, port)
        if addresses:
            if addresses != ["127.0.0.1"]:
                raise AssertionError("SVC UDP not restricted to loopback")
            print("P3 PASS SVC UDP loopback only")
            return
        time.sleep(.2)
    raise TimeoutError("missing SVC UDP socket")


def main():
    args = options()
    svc = fetch(args.cache / SVC_NAME, SVC_URL, SVC_SHA)
    residents = build("residents", args.cache)
    voice = build("voice", args.cache, [residents, svc])
    for install in (True, False):
        lab = Lab(args, [residents, voice, svc] if install else [voice])
        if install:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.bind(("127.0.0.1", 0))
                udp = sock.getsockname()[1]
            config = lab.home / "plugins/voicechat/voicechat-server.properties"
            config.parent.mkdir()
            config.write_text(f"bind_address=127.0.0.1\nport={udp}\nvoice_host=127.0.0.1:{udp}\n"
                              "force_voice_chat=false\nallow_recording=false\n", "ascii")
        with lab.run():
            if install:
                check_udp(lab.proc.pid, udp)
            lab.send("qdvoice status")
            state = str(install).lower()
            lab.wait(f"QDVOICE ready={state} residents={state} active=0")
            lab.send("qdvoice codec")
            result = lab.wait("QDVOICE codec=PASS frames=50 samples=48000 .*packets=0 segment=true" if install
                              else "QDVOICE codec=UNAVAILABLE text=true")
            print(result)
            peer = Witness(lab.port, "QdVoice").start()
            lab.peers.append(peer)
            peer.expect("qdvoice status", "state=OPT_OUT")
            peer.expect("qdvoice on", "state=NO_VOICE")
            peer.expect("qdvoice talk", "请先连接语音")
            peer.expect("qdvoice status", "state=NO_VOICE active=false text=true talk=false")
            peer.expect("qdvoice test", "茶摊的铃响了")
            peer.expect("qdvoice mute", "state=MUTED")
            peer.expect("qdvoice unmute", "state=NO_VOICE")
            if install:
                lab.send("time set day")
                lab.send("tp QdVoice 8.5 -60 8.5")
                time.sleep(1)
                lab.send("fill 2 -60 2 14 -58 14 glass outline")
                lab.send("fill 3 -60 3 13 -58 13 air")
                lab.send("qdr spawn QdVoice")
                lab.wait("P2 SPAWN loaded=12")
                time.sleep(1)
                peer.expect("qdr talk r01 hello", "木槿　初次见面")
            peer.expect("qdvoice off", "state=OPT_OUT")
            lab.send("qdvoice status")
            lab.wait("active=0 submitted=0 stopped=0 failed=0 .*capture=false text=true")
            peer.check()
        lab.wait("QDVOICE closed active=0")
        if install and bindings(lab.proc.pid, udp):
            raise AssertionError("SVC did not release UDP")
        print("P3 PASS protocol 777 text, lifecycle, voice client absent, SVC installed =", install)


if __name__ == "__main__":
    main()
