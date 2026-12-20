"""Walk the illustrated tutorial and resident list with virtual Controlify input in a new Paper Lab."""
import argparse
from pathlib import Path
import time

import pad
import village as t


def tour(lab,tmp,scene,log):
    def keys(buttons):
        for key in buttons.split():
            scene("joy-"+key,.68)

    def shot(name):
        scene("shot-"+name,.95)
        assert "QDLAB recorded shot-"+name in log()
        lines=[line.split("QDLAB ")[-1] for line in log().splitlines()
               if "QDLAB screen shot-"+name+" " in line or "QDLAB selected shot-"+name+" " in line]
        selected=" ".join("".join(c for c in line if not 0xe000<=ord(c)<=0xf8ff) for line in lines)
        expected={"booklet":"任务指引","atlas":"找人","lesson":"带我找街坊","places":"云津里","people":"木槿 · 码头药师"}.get(name)
        if expected:
            assert "selected shot-"+name+" "+expected in selected, (name,selected)
        else:
            assert not lines and "QDLAB world shot-"+name in log()
        print("FRAME",name,selected,flush=True)

    scene("joy-connect",2)
    assert "Qideng Lab Gamepad" in log()
    lab.send("time set 1000")
    lab.send("weather clear")
    t._move(lab,"-3.5 71 7.5 -80 22")
    time.sleep(3)
    shot("arrival")
    keys("x down down")
    shot("booklet")
    keys("a down down")
    shot("atlas")
    keys("right a down down")
    shot("lesson")
    keys("b")
    keys("x down down a down down a down down")
    shot("places")
    keys("a down down")
    shot("people")
    keys("a")
    time.sleep(1.4)
    shot("lights")
    print(t.yard.send(lab,"commonscheck","COMMONS ready=true"), flush=True)
    scene("exit")
    print("PASS virtual Controlify to world, one D-pad focus per visible button",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path)
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    pad.run(args,args.client_home,tour)
