"""Controlify + real client, no private profile, keyboard shortcut, slash command or autofill."""
from build_city import prepare,loaded,t,yard
from pathlib import Path
import argparse
import time
import pad


def route(lab,tmp,scene,log):
    def press(keys):
        for key in keys.split():scene("joy-"+key,.62)
    def shot(name,title="",focus=""):
        scene("shot-"+name,1.25)
        out=log()
        assert "QDLAB recorded shot-"+name in out
        if title:assert "QDLAB screen shot-"+name+" "+title in out,(name,title)
        else:assert "QDLAB world shot-"+name in out,name
        if focus:assert "QDLAB selected shot-"+name+" "+focus in out,(name,focus)
    scene("joy-connect",2)
    shot("connected")
    assert "Qideng Lab Gamepad" in log()
    for hand in ("mainhand","offhand"):
        lab.send("item replace entity QdCity weapon."+hand+" with minecraft:air")
    lab.send("time set 1000")
    lab.send("weather clear")
    time.sleep(1.5)
    press("x down down a down down")
    shot("guidekey","栖灯云城  ·  行旅手册","任务指引")
    press("a down down a down down left down")
    shot("guildkey","任务指引  ·  灯河三镇","冒险者公会")
    press("a down down left")
    shot("westkey","冒险者公会","街坊来信")
    press("down down down down")
    shot("routekey","冒险者公会","指向公会")
    press("a")
    time.sleep(2)
    shot("depart")
    t._move(lab,"-7.5 71 .5 90 -10")
    time.sleep(2)
    shot("cloudgate")
    t._move(lab,"-19.5 71 -6.5 90 -6")
    time.sleep(2)
    shot("eaststeps")
    t._move(lab,"-28.5 75 -6.5 128 4")
    time.sleep(2)
    shot("infront")
    t._move(lab,"0.5 71 21.5 0 0")
    time.sleep(1.5)
    press("x down down a down down a down down a down down left down a down down left")
    shot("notekey","冒险者公会","街坊来信")
    press("a")
    shot("note","街坊来信")
    press("down down left a")
    shot("witnesscard","街坊手帖")
    press("b")
    shot("gameback")
    print("PASS empty hand via virtual Controlify, routes, guild, notes, contact and cancel",flush=True)
    # A real gamepad route to the first fork. The fixture only sets the spawn and orientation.
    t._move(lab,"-43.5 75 -14.5 0 85")
    time.sleep(3)
    press("x down down a down down")
    shot("storyguide","栖灯云城  ·  行旅手册","任务指引")
    press("a down down a down down left down")
    shot("storyguild","任务指引  ·  灯河三镇","冒险者公会")
    press("a down down left")
    shot("storydesk","冒险者公会","街坊来信")
    press("down down down down")
    shot("storykey","冒险者公会","长篇 · 七盏归灯")
    press("a down down left")
    shot("storychoice","七盏归灯","让闻潮认绳结")
    press("right")
    shot("storyseal","七盏归灯","请雨笺查蜡印")
    press("a down down left")
    shot("storyaccepted","七盏归灯","指向报亭")
    from expeditions import saved
    story=saved(lab)[0]["serialStory"]
    assert story["first"]==2 and story["part"]==1 and len(story["pages"])==1
    press("b")
    shot("storyexit")
    print("PASS Controlify only, guild route, choose second witness, actual saved fork and close",flush=True)
    t._move(lab,"-48.5 91 -45.5 180 -5")
    time.sleep(2)
    shot("landing")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path)
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    pad.run(args,args.client_home,route,setup=prepare,on_ready=loaded)
