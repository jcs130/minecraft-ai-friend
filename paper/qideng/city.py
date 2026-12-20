"""Run one new city on loopback with all four plugins, SVC and BetonQuest."""
from pathlib import Path
import sys
import shutil
import socket
import time

sys.path.insert(0, str(Path(__file__).resolve().parent / "core/it"))
import tea
from lab import options
from build import build, fetch
from voice import replay as voice
from story import replay as story
from growth import it as growth


def city(args):
    lab = story.setup(args)
    svc = fetch(args.cache / voice.SVC_NAME, voice.SVC_URL, voice.SVC_SHA)
    residents = build("residents", args.cache)
    jars = [svc, residents, build("growth", args.cache), build("voice", args.cache, [residents, svc])]
    for jar in jars:
        shutil.copy(jar, lab.home / "plugins")
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind(("127.0.0.1", 0))
        udp = sock.getsockname()[1]
    config = lab.home / "plugins/voicechat/voicechat-server.properties"
    config.parent.mkdir()
    config.write_text(f"bind_address=127.0.0.1\nport={udp}\nvoice_host=127.0.0.1:{udp}\n"
                      "force_voice_chat=false\nallow_recording=false\n", "ascii")
    return lab, udp


def read_lamp(lab, buyer):
    buyer.close()
    lab.wait("QdTea left the game")
    p = story.Reader(lab.port, "QdTea", "tea", "posted").start()
    lab.peers.append(p)
    story.reopen([p])
    story.pick([p], story.ROUTE["tea"])
    story.pick([p], story.PROOF["tea"])
    story.expect([p], lambda reader: reader.offered("和伙伴回桥头"), "tea proof")
    lab.send("clear QdTea bread 0")
    lab.wait("Found 2 .*QdTea")
    print("CITY PASS same player, same two tagged loaves, tea witness unlocked", flush=True)


def speak(lab):
    listener = voice.Witness(lab.port, "QdVoice").start()
    lab.peers.append(listener)
    lab.send("tp QdVoice 24.5 -60 24.5")
    time.sleep(1)
    lab.send("fill 18 -60 18 30 -58 30 glass outline")
    lab.send("fill 19 -60 19 29 -58 29 air")
    lab.send("qdr spawn QdVoice")
    lab.wait("P2 SPAWN loaded=12")
    listener.expect("qdvoice on", "state=NO_VOICE")
    listener.expect("qdr talk r01 hello", "木槿　初次见面")
    listener.expect("qdvoice off", "state=OPT_OUT")
    print("CITY PASS resident reply with voice fallback", flush=True)


def main():
    lab, udp = city(options())
    with lab.run():
        voice.check_udp(lab.proc.pid, udp)
        lab.send("qdvoice status")
        lab.wait("QDVOICE ready=true residents=true active=0")
        buyer, other = tea.setup(lab)
        tea.basic(lab, buyer, other)
        read_lamp(lab, buyer)
        speak(lab)
        growth.probe(lab)
        lab.send("qd inspect")
        lab.wait("permission=true credit=1 loaded=true stall=true active=false")
    if voice.bindings(lab.proc.pid, udp):
        raise AssertionError("voice socket still in use")
    growth.verify_receipts(lab.home)
    print("CITY PASS integrated Paper 26.3 #277 and shutdown")


if __name__ == "__main__":
    main()
