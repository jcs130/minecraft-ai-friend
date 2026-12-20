"""Exercise the visible voice entry, one-use consent and one private synthetic SVC turn."""
import base64
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "society/it"))
import speech
from speech import ACTOR, ISLAND, ROOT, tea, test, yard, sky

NAMED = "--named" in sys.argv
if NAMED:
    sys.argv.remove("--named")


class Offer:
    """Require a real clickable offer. Use the exact run_command action encoded by Paper."""
    def search(self, frame):
        return "〔语音交谈〕" in frame and "run_command" in frame and "/qdvoice panel" in frame


class Caption(speech.Caption):
    def search(self, frame):
        # Report the stage, never the transcript or the voice session details.
        for marker, stage in (("没认出你在叫谁", "target"), ("刚才没听清", "recognition"),
                              ("居民私聊已结束", "authorization")):
            if marker in frame:
                raise AssertionError("private turn rejected at " + stage)
        return super().search(frame)


def position(lab, p, view):
    lab.send("weather clear")
    lab.send("time set 1000")
    if ISLAND:
        with sky._observe(lab, p) as (wire, _):
            wire.arrive(lab, None, sky.HOME, sky.DEPARTURE)
            wire.arrive(lab, "sky", sky.SKY, sky.BRIDGE, yaw=180)
            sky._warp(lab, wire, 13, "苏璃", (-9.5, 97., 29.5))
            return tea.speaker_uuid(lab, wire)
    speech._move(lab, "4.5 71 7.5 180 0")
    speech._settled(lab, 0, False)
    speech._position(lab, 5)
    who = speech._single(lab, "qd_resident_r01")
    view.check_face(who, "r01", False)
    return who


def dialog(p, view):
    p.command("qdvoice panel")
    page = view.page("灯河 · 语音交谈")
    assert "echo_shard" in str(page["body"]) and "不保存录音" in str(page["body"])
    return page


def exercise(lab, p, view, peer, udp, who, question):
    def write(data):
        peer.stdin.write(data + b"\n")
        peer.stdin.flush()

    def quiet():
        yard.send(lab, "qdvoice status", "active=0 submitted=0 .*capture=false")
        yard.send(lab, "skyvoice status", "SKYVOICE local=true .*asr=false tts=false pending=0")

    write(tea.request_session(p, udp))
    assert peer.stdout.readline().strip() == b"CONNECTED"
    tea.payload(p, "voicechat:update_state", b"\0")
    p.wait(Offer(), 8)
    quiet()
    first = dialog(p, view)
    time.sleep(.42)
    current = dialog(p, view)
    view.choose(first, "同意收听与本机转写")
    time.sleep(.32)
    quiet()
    print("PASS connected, offered and opened without capture, obsolete button rejected", flush=True)
    look = "0 85" if NAMED else f"facing entity {who} eyes"
    yard.send(lab, "execute at QdCity run tp QdCity ~ ~ ~ " + look, "Teleported QdCity")
    view.choose(current, "同意收听与本机转写")
    p.wait("已同意本次浮岛私聊" if ISLAND else "已同意本次居民私聊")
    yard.send(lab, "qdvoice status", "capture=true")
    print("PASS current consent button enabled private input", flush=True)
    time.sleep(.85)
    write(question)
    assert re.fullmatch(rb"SENT frames=\d+", peer.stdout.readline().strip())
    caption = Caption()
    p.wait(caption, 28)
    reply = peer.stdout.readline().strip()
    assert re.fullmatch(rb"RECEIVED entity=true frames=[1-9]\d+ peak=\d+ flushed=true", reply), reply
    audio = peer.stdout.readline().strip()
    print("PASS", "named" if NAMED else "gaze", ACTOR, reply.decode(), flush=True)
    view.choose(dialog(p, view), "结束私聊 · 保留收听")
    p.wait("已结束居民私聊")
    yard.send(lab, "qdvoice status", "active=0 submitted=1 .*failed=0 .*capture=false")
    panel = dialog(p, view)
    assert "正在收听，未开启转写" in str(panel)
    view.choose(panel, "全部关闭")
    p.wait("已结束居民私聊")
    assert "未开启居民语音" in str(dialog(p, view))
    write(b"stop")
    assert peer.wait(8) == 0
    return caption, audio


def run(args, folder, home):
    for line in (ROOT / "cloud/speech/models.sha256").read_text("utf-8").splitlines():
        digest, name = line.split(maxsplit=1)
        assert hashlib.sha256((home / name).read_bytes()).hexdigest() == digest
    assert (home / "tts/qiandeng.local.json").is_file()
    story = "茶馆" if ISLAND else "薄荷"
    words = (ACTOR + "，" if NAMED else "") + "你好，我喜欢蓝色，请你说说" + story + "的故事。"
    question = tea.offline(home, "tts", b"mia " + base64.b64encode(words.encode()))
    heard = base64.b64decode(tea.offline(home, "asr", question), validate=True).decode()
    assert story in heard and "蓝色" in heard
    lab, udp = test.prepare(args, test.LOCAL)
    plugins = lab.home / "plugins"
    cp = tea.compile_peer(folder, plugins / yard.base.voice.SVC_NAME, args.cache)
    config = plugins / "QidengSkyVoice/local.properties"
    config.parent.mkdir()
    paths = []
    for mode in ("asr", "tts"):
        paths += [f"{mode}.python={tea.runtime(home, mode).as_posix()}", f"{mode}.home={(home / mode).as_posix()}"]
    config.write_text("\n".join(paths + ["tts.cast=qiandeng", ""]), "utf-8")
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid, udp)
            p, view = test.enter(lab)
            who = position(lab, p, view)
            cmd = [tea.build.jdk("java"), "-XX:ActiveProcessorCount=2", "-Xmx192m", "-cp", cp,
                   "TeaPeer", str(udp), str(who)]
            with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=folder) as peer:
                try:
                    caption, audio = exercise(lab, p, view, peer, udp, who, question)
                finally:
                    if peer.poll() is None:
                        peer.kill()
            assert test.stats(lab)["islandTurns" if ISLAND else "private"] == 1
            yard.detach(lab, p)
            yard.send(lab, "save-all flush", "Saved the game", 40)
    finally:
        yard.base.assert_clean(lab)
    caption.compare(speech.transcribe(home, audio))
    print("PASS one turn, recovered private speech, dialog pause and full opt-out", flush=True)


if __name__ == "__main__":
    args = yard.base.options()
    home = Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=args.cache) as tmp:
        run(args, Path(tmp), home)
