"""Controller smoke test in the disposable 26.3 client. Optional client mods are never bundled."""
import argparse
import json
import shutil
import time
from pathlib import Path

import render_lab as g
import village as t
from village import yard

MODS={
    "controlify-4.1.0+mc26.3-universal.jar":"8a056fcffd152da4a4dcbafbacd9b21c17ccab92a19c74b6f59d0b2d12bda3be",
    "yet_another_config_lib_v3-3.9.12+26.3-fabric.jar":"58f92e6ba2aa8953ef173678f77fb75905f45c60896a9c71b22463baacdd7454",
}


def run(args,home,steps,setup=t.prepare,on_ready=None):
    controller=next(iter(MODS))
    tmp=g.prep(home,args.cache,ysm=args.modern_ysm,controller=g.check(args.cache/controller,MODS[controller]))
    config=tmp/'config'/'controlify'/'controlify.json'
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({"schema_version":17,"global":{"out_of_focus_input":True},"devices":{}}),"utf8")
    for name,expected in MODS.items():
        shutil.copy2(g.check(args.cache/name,expected),tmp/"mods"/name)
    lab,udp=setup(args)
    print("PAD LAB",tmp.name,lab.home.name,flush=True)
    def log():return (tmp/"client-lab.log").read_text("utf8",errors="replace")
    try:
        with lab.run():
            if on_ready:on_ready(lab)
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p=g.start(tmp,home,lab.port)
            def wait(value,timeout):
                t0=time.monotonic()
                while value not in log():
                    if time.monotonic()-t0>timeout or p.poll() is not None:raise AssertionError((value,p.returncode))
                    time.sleep(.2)
            def scene(name,delay=1.1):
                assert p.poll()==None and not (tmp/"scene.lab").exists()
                count=log().count("QDLAB accepted "+name+"\n")
                f=tmp/"scene.tmp"
                f.write_text(name,"ascii");f.rename(tmp/"scene.lab")
                start=time.monotonic()
                while log().count("QDLAB accepted "+name+"\n")<=count:
                    if time.monotonic()-start>10 or p.poll() is not None:raise AssertionError(name)
                    time.sleep(.1)
                time.sleep(delay)
            try:
                wait("QDLAB joined",105)
                time.sleep(4)
                if args.modern_ysm:
                    wait("Sync state: PREPARING",30)
                else:
                    assert "Sync state: PREPARING" not in log()
                yard.send(lab,"commonscheck","COMMONS ready=true verified=1 basic=1 unsafe=0")
                if not (tmp/"accept-theme.lab").is_file():scene("on")
                t.until(lab,lambda state:state['packs']==1,"accepted artwork",43)
                time.sleep(2)
                try:
                    steps(lab,tmp,scene,log)
                finally:
                    if p.poll() is None:
                        # Process device removal while the event loop and native callbacks are still live.
                        scene("joy-disconnect",2)
                        scene("clear",3)
                        t.until(lab,lambda state:state["packs"]==0,"released artwork before shutdown",30)
            finally:
                code=g.stop(p,tmp)
            assert code==0,("client exit",code)
            yard.send(lab,"list","There are 0 of a max",20)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


def exercise(lab,tmp,scene,log):
    def press(keys):
        for key in keys.split():scene("joy-"+key,.56)
    def shot(name,title="",focus="",ticket=False):
        scene("shot-"+name,.6)
        out=log()
        assert "QDLAB recorded shot-"+name in out
        if title:assert "QDLAB screen shot-"+name+" "+title in out,(name,title)
        else:assert "QDLAB world shot-"+name in out,name
        if focus:
            marker="QDLAB selected shot-"+name+" "
            labels=[line.split(marker,1)[1] for line in out.splitlines() if marker in line]
            assert len(labels)==1,(name,labels)
            if ticket:assert any(0xe470<=ord(c)<=0xe475 for c in labels[0]),(name,"missing three-column ticket")
            visible="".join(c for c in labels[0] if not 0xe000<=ord(c)<=0xf8ff)
            assert visible==focus,(name,focus,visible)
    scene("joy-connect",2)
    shot("connected")
    assert "Qideng Lab Gamepad" in log()
    # New stories are opt-in. Load a chapter fixture, then use only gamepad input for its choices.
    from chapters import visit
    lab.send("time set 2000")
    lab.send("weather clear")
    for hand in ("mainhand","offhand"):
        lab.send("item replace entity QdCity weapon."+hand+" with minecraft:air")
    t._move(lab,"0.5 71 19.5")
    t._settled(lab,0,False)
    visit(lab,"r01")
    scene("memory-scene")
    story="灯河故事  ·  渡口的薄荷结"
    press("down down")
    shot("advance",story,"听下去")
    press("a down down right")
    shot("choice",story,"先闻一闻叶子")
    press("a down down right")
    shot("reaction",story,"换个回答")
    press("b")
    shot("game")
    print("PASS Controlify D-pad, confirm, dialogue branch, cancel to world",flush=True)
    t._move(lab,"0.5 71 21.5 0 0")
    time.sleep(.9)
    for index,destination in enumerate(("任务指引","聊天")):
        # No confirm or injected widget focus between opening the illustrated page and selecting a ticket.
        press("x down down")
        if index:press("right right")
        shot("chatkey" if index else "guidekey","栖灯云城  ·  行旅手册",destination,ticket=True)
        press("a")
        if not index:
            shot("direction","任务指引  ·  灯河三镇")
            press("b")
    shot("contacts","聊天  ·  木槿")
    press("down down left")
    shot("friend","聊天  ·  木槿","加为好友")
    press("a")
    time.sleep(.7)
    press("down down down right")
    shot("quick","聊天  ·  写给 木槿","快捷回复")
    press("a down down right")
    shot("ask","快捷回复","有任务吗？")
    press("a")
    time.sleep(.7)
    shot("invite","同行邀约  ·  风里的薄荷")
    press("b")
    shot("gameback")
    print("PASS Controlify handbook, guide, chat, resident friendship and task invitation",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path,help="Optional pinned ModernYSM client, no wardrobe enrolment")
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    def residents_only(args):
        lab,udp=t.prepare(args)
        # This route checks the first resident conversation before a partner enters the list.
        # portal/tests/client_lab.py covers the normal welcome partner on the same gamepad.
        cfg=lab.home/"plugins/QidengAgents/config.yml"
        cfg.parent.mkdir(exist_ok=True)
        cfg.write_text((t.ROOT/"agents/src/main/resources/config.yml").read_text("utf8").replace("welcome-partner: true","welcome-partner: false"),"utf8")
        return lab,udp
    run(args,args.client_home,exercise,setup=residents_only)
