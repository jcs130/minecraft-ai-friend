"""Build a private offline walkthrough from shipped tiles, dialogue and published synthetic lab captures."""
import argparse
import base64
import json
import re
from pathlib import Path

from stories import CAST, WITNESSES

ROOT = Path(__file__).resolve().parent
PEOPLE = dict(r05="归帆", r06="素织", r01="木槿", r02="闻潮", r09="竹声", r10="阿禾", mia="米娅", suli="苏璃")
SHOTS = [
    ("folk","街头相遇","走到居民身边跟他聊聊。想听往事时，在行旅手册的「任务指引」里选「灯河故事」。"),
    ("memory","夜船","开头给出时间、地点和要找的东西。"),
    ("pensive","听她说","对话时看神态和提示，台词在下方。"),
    ("choice","手柄选答","方向键移动到「先闻一闻叶子」，按确认键。"),
    ("proof","听取证词","选了薄荷，就去渡口见闻潮，看看他在哪里摘的。"),
    ("guidekey","手柄手册","双手空着，把准星移开人物，按交换副手键。用方向键选中「任务指引」，按确认键。"),
    ("guide","任务指引","点路签了解目标，确认后才开始追踪。"),
    ("history","聊天记录","左栏点头像，右边看消息。可用快捷回复或输入文字。"),
    ("trip","同行邀约","加为好友后，可以接受、婉拒或关闭主动邀请。"),
    ("skill","技能介绍","技能页给出条件和效果。学习与授权需另外确认。"),
]


def png(path):
    data = path.read_bytes()
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError(path.name)
    return "data:image/png;base64," + base64.b64encode(data).decode("ascii")


def chapters():
    source = (ROOT / "src/main/java/city/qideng/society/Chapter.java").read_text("utf8")
    entries = source.split("new Chapter(")[1:]
    if len(entries) != len(CAST):
        raise ValueError("unexpected cast")
    for n, entry in enumerate(entries):
        fields = re.findall(r'"([^"\\]*)"', entry)
        if len(fields) != 20 or fields[:2] != [CAST[n], WITNESSES[n]]:
            raise ValueError("check Chapter and atlas order")
        lead, witness = fields[:2]
        frames = [lead+"_"+str(i) for i in range(8)] + ["clue_"+witness+"_"+str(i) for i in range(4)]
        yield [PEOPLE[lead], PEOPLE[witness], *fields[2:], [png(ROOT/"chapters"/(key+".png")) for key in frames]]


def build():
    photos = [[title,tip,png(ROOT.parent/"reports"/"qd17"/(key+".png"))] for key,title,tip in SHOTS]
    template = (ROOT/"preview.html").read_text("utf8")
    data = json.dumps([list(chapters()),photos], ensure_ascii=False, separators=(",",":"))
    return template.replace("/* stories */[[],[]]", data.replace("</", "<\\/"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    target = parser.parse_args().output
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_text(build(),"utf8",newline="\n")
    print(target.name, target.stat().st_size)
