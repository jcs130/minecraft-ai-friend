"""Two authenticated protocol clients on a fresh loopback world only."""
from pathlib import Path
import sys
import time
import struct
import shutil

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "access"))
from peer import Peer, prepare, assert_clean
from client import _string
from lab import options
import accounts
from city import city, voice
from frontier import world
from install import artifacts, provision
from checks import check_pack, check_build, check_restored
from life_check import check_life, check_life_restart
from landmark_check import check_landmarks
from repair_check import check_repair, hold_repair, finish_repair


class Citizen(Peer):
    def _receive(self, ident, buf):
        # Protocol 777 separates disguised chat (whispers and /shout) from
        # player chat. Use the same redacted in-memory matcher as for system text.
        if self.phase == "play" and ident in (0x21, 0x42):
            ident = 0x7C
        return super()._receive(ident, buf)

    def say(self, text):
        self._guard()
        self._send(0x09, _string(text) + struct.pack(">qq", int(time.time()*1000), 0) + bytes(6))


def setup(args):
    lab, udp = city(args)
    world.provision(lab, args)
    with (lab.home / "plugins/QidengFrontier/config.yml").open("a", encoding="ascii") as config:
        config.write("creeper-repair-seconds: 4\n")
    folder = lab.home / "plugins/QidengResidents"
    folder.mkdir()
    (folder / "config.yml").write_text("frontier-shops: true\ntown-life: true\n", "ascii")
    prepare(lab)
    accounts.provision(lab.home, accounts.artifacts(args.cache))
    provision(lab.home, artifacts(args.cache))
    for src, dest in (("auth-libraries", "libraries"), ("commons-libraries", "libraries"),
                      ("commons-lp", "plugins/LuckPerms/libs")):
        if (args.cache / src).is_dir():
            shutil.copytree(args.cache / src, lab.home / dest, dirs_exist_ok=True)
    return lab, udp


def test(lab, command, pattern, seconds=20):
    lab.send(command)
    return lab.wait(pattern, seconds)


def enter(lab, name="QdCity", again=False, count=1):
    p = Citizen(lab, name).start()
    p.wait("首次 /register")
    p.command("rank")
    p.wait("请先完成账号验证")
    test(lab, "qdaccess", f"verified={count-1} pending=1 pendingVoice=0")
    p.login() if again else p.register()
    p.wait("验证通过", 20)
    p.wait("栖灯手册")
    test(lab, "commonscheck", f"COMMONS ready=true verified={count} basic={count} unsafe=0")
    return p


def home_limit(p, start, cap):
    for i in range(start, cap + 1):
        p.command("sethome base" + str(i))
        p.wait("成功设置家")
    p.command("sethome surplus")
    p.wait("最多可以设置")
    print("PASS actual personal home limit", cap, flush=True)


def arrive(p, x):
    for _ in range(65):
        p.check()
        if abs(p.pose[0] - x) < 2:
            return
        time.sleep(.2)
    raise AssertionError(("unexpected arrival", p.pose, x))


def social(lab, p):
    q = enter(lab, "QdOther", count=2)
    test(lab, "tp QdOther 0.5 71 0.5", "Teleported QdOther")
    p.say("QdLocalTest")
    q.wait("QdLocalTest")
    p.command("menu tools")
    p.wait("栖灯城务手册")
    p.command("rank")
    p.wait("旅人 · 家 3")
    home_limit(p, 1, 3)
    p.command("warp cherry")
    p.wait("驿站抵达 · 杉岚宿", 25)
    arrive(p, -112)
    p.say("QdRemoteTest")
    p.wait("附近 48 格内没有其他玩家收听")
    try:
        q.wait("QdRemoteTest", .6)
    except TimeoutError:
        q.check()
    else:
        raise AssertionError("local chat crossed the town boundary")
    print("PASS local chat in town and no delivery 112 blocks away", flush=True)
    for alias in ("msg", "tell", "w"):
        p.command(alias+" QdOther hello"+alias)
        q.wait("hello"+alias)
    p.command("shout QidengAcross")
    q.wait("QidengAcross")
    p.command("shout second")
    p.wait("喊话冷却中")
    p.command("tpa QdOther")
    q.wait("请求传送到你的位置")
    q.command("tpdeny")
    p.wait("拒绝了你的传送请求")
    arrive(p, -112)
    p.command("tpa QdOther")
    q.wait("请求传送到你的位置")
    q.command("tpaccept")
    p.wait("接受了你的传送请求")
    arrive(p, 0)
    p.command("warp plains")
    p.wait("驿站抵达 · 白石镇", 25)
    arrive(p, 112)
    time.sleep(2)
    p.command("rank")
    p.wait("行旅 · 家 5")
    home_limit(p, 4, 5)
    p.command("spawn")
    p.wait("驿站抵达 · 云津里")
    arrive(p, 0)
    p.command("warp cherry")
    p.wait("驿站抵达 · 杉岚宿")
    p.command("home base1")
    arrive(p, 0)
    print("PASS private messages, shout cooldown, deny and accept, town warp, spawn, home", flush=True)
    q.close()
    lab.wait("QdOther left the game")


def main():
    lab, udp = setup(options())
    try:
        with lab.run():
            voice.check_udp(lab.proc.pid, udp)
            p = enter(lab)
            test(lab, "tp QdCity 0.5 71 0.5", "Teleported QdCity")
            social(lab, p)
            check_build(lab, p)
            check_landmarks(lab, p)
            check_repair(lab, p)
            check_pack(lab, p)
            check_life(lab, p)
            p.command("rank")
            p.wait("乡贤 · 家 8")
            home_limit(p, 6, 8)
            test(lab, "commonscheck", "basic=1 unsafe=0 posts=6 born=6")
            hold_repair(lab, p)
        with lab.run():
            p = enter(lab, again=True)
            p.command("rank")
            p.wait("乡贤 · 家 8")
            home_limit(p, 9, 8)
            finish_repair(lab, p)
            check_restored(lab, p)
            check_life_restart(lab, p)
            test(lab, "commonscheck", "basic=1 unsafe=0 posts=6 born=0")
            time.sleep(5)
    finally:
        assert_clean(lab)
    print("PASS persistent ranks, posts and clean logs", flush=True)


if __name__ == "__main__":
    main()
