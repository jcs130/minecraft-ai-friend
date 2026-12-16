"""Disposable Paper + SVC. Natural partner speech, a vanilla bystander and their caption preference."""
import base64
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "society/it"))
from speech import tea, test, transcribe, yard

# The first question deliberately has neither an address nor a trigger word.
TURNS = (
    ("你是做什么工作的？", "工作|做什么", "一本没写完的食谱", "食谱|客人|口味|写完"),
    ("伙伴，请帮我做一份面包。", "面包", "我先核对要用的材料", "核对|材料"),
)


class Inbox:
    """Count whole player-visible messages up to a test barrier, keeping no protocol payloads."""
    def __init__(self, number):
        self.end = "qd-nearby-end-" + str(number)
        self.question, self.answer = TURNS[number][1:3]
        self.captions = self.replies = 0

    def search(self, frame):
        if "[语音识别]" in frame:
            assert "[附近]" in frame and "QdCity：" in frame and re.search(self.question, frame)
            self.captions += 1
        if "〔伙伴〕" in frame or self.answer in frame:
            assert "〔伙伴〕萤草" in frame and self.answer in frame
            self.replies += 1
        return self.end in frame


def prepare_players(lab):
    owner, _ = test.enter(lab)
    observer, _ = test.enter(lab, "QdOther", 2)
    lab.send("weather clear")
    lab.send("time set 1000")
    # Use a separate landing high above every resident and leave the second player outside
    # the eight-block conversation group but inside normal SVC hearing range.
    yard.send(lab, "fill 2 130 2 24 130 14 minecraft:stone", "Successfully filled")
    observer.command("partner off")
    observer.wait("已暂停伙伴随行")
    yard.send(lab, "tp QdOther 19.5 131 8.5", "Teleported QdOther")
    test._move(lab, "8.5 131 8.5 0 0")
    time.sleep(1)
    owner.command("partner role 2")
    owner.wait("旅店学徒")
    time.sleep(.45)
    owner.command("partner name 萤草")
    owner.wait("萤草 · 旅店学徒")
    time.sleep(.7)
    body = test._single(lab, "qd_private_companion")
    # Yaw 0 looks south. Put the live partner to the north, outside the crosshair.
    yard.send(lab, f"tp {body} 8.5 131 6.5 0 0", "Teleported")
    return owner, observer, body


def converse(lab, folder, cp, udp, questions):
    owner, observer, body = prepare_players(lab)
    cmd = [tea.build.jdk("java"), "-XX:ActiveProcessorCount=2", "-Xmx192m", "-cp", cp,
           "TeaPeer", str(udp), str(body)]
    audio = []
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=folder) as peer:
        def write(raw):
            peer.stdin.write(raw + b"\n")
            peer.stdin.flush()
        try:
            write(tea.request_session(owner, udp))
            assert peer.stdout.readline().strip() == b"CONNECTED"
            tea.payload(owner, "voicechat:update_state", b"\0")
            time.sleep(1.5)
            # Only the owner has SVC. Neither player has clicked a character or enabled a voice mode.
            yard.send(lab, "qdvoice status", "submitted=0 .*capture=true .*private=0 focused=1")
            for index, question in enumerate(questions):
                if index:
                    observer.command("qdvoice captions off")
                    observer.wait("已关闭附近语音字幕")
                    time.sleep(1)
                yard.send(lab, "execute at QdCity if entity @a[name=QdOther,distance=10..12]")
                yard.send(lab, "execute at QdCity if entity @e[tag=qd_private_companion,distance=..2.5]")
                assert test._single(lab, "qd_private_companion") == body
                write((b"second " if index else b"") + question)
                assert re.fullmatch(rb"SENT frames=[1-9]\d*", peer.stdout.readline().strip())
                result = peer.stdout.readline().strip()
                assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true", result), result
                audio.append(peer.stdout.readline().strip())
                time.sleep(.55)
                yard.send(lab, "qdvoice status", f"active=0 submitted={index+1} .*failed=0 .*private=0")
                mine, theirs = Inbox(index), Inbox(index)
                lab.send(f'tellraw @a {{"text":"{mine.end}"}}')
                owner.wait(mine)
                observer.wait(theirs)
                assert (mine.captions, mine.replies) == (1, 1), (mine.captions, mine.replies)
                assert (theirs.captions, theirs.replies) == (1-index, 0), (theirs.captions, theirs.replies)
                print("PASS natural SVC", index+1, result.decode(), "owner=1 observer=", theirs.captions,
                      "private response only", flush=True)
            write(b"stop")
            assert peer.wait(8) == 0
        finally:
            if peer.poll() is None:
                peer.kill()
    yard.detach(lab, observer, owner)
    return audio


def run(args, folder, home):
    assert (home / "tts/qiandeng.local.json").is_file()
    questions = []
    for words, pattern, _, _ in TURNS:
        pcm = tea.offline(home, "tts", b"mia " + base64.b64encode(words.encode()))
        check = base64.b64decode(tea.offline(home, "asr", pcm), validate=True).decode()
        assert re.search(pattern, check), "unexpected synthetic question"
        questions.append(pcm)
    lab, udp = test.prepare(args, local=False)
    print("NEARBY VOICE LAB", lab.home.name, flush=True)
    plugins = lab.home / "plugins"
    # Remove only the lab's explicit opt-in override. Exercise the shipped automatic setting.
    (plugins / "QidengVoice/config.yml").unlink()
    props = ["tts.cast=qiandeng"]
    for mode in ("asr", "tts"):
        props += [f"{mode}.python={tea.runtime(home, mode).as_posix()}", f"{mode}.home={(home/mode).as_posix()}"]
    config = plugins / "QidengSkyVoice/local.properties"
    config.parent.mkdir()
    config.write_text("\n".join(props)+"\n", "utf8")
    cp = tea.compile_peer(folder, plugins / yard.base.voice.SVC_NAME, args.cache)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            audio = converse(lab, folder, cp, udp, questions)
        test.clean(lab, ("做什么工作", "请帮我做一份面包"))
    finally:
        yard.base.assert_clean(lab)
    for pcm, turn in zip(audio, TURNS, strict=True):
        assert re.search(turn[3], transcribe(home, pcm)), "unexpected partner voice"
    print("PASS two distinct partner replies recognized offline from the expected entity", flush=True)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Tests require assertions enabled")
    args = yard.base.options()
    home = Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=args.cache) as tmp:
        run(args, Path(tmp), home)
