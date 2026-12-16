"""Render the travel studio in a disposable client. The private collection stays with the operator."""
import argparse,time
from pathlib import Path
from keepsake_it import fixture,loaded,t,yard
import pad

def tour(lab,tmp,scene,log):
    scene("joy-connect",2)
    lab.send("weather clear")
    lab.send("time set 1000")
    t._move(lab,"-40.5 73 2.5 180 -12")
    time.sleep(6)
    def shot(name,title=""):
        scene("shot-"+name,1.2)
        assert "QDLAB recorded shot-"+name in log(),name
        if title:assert "QDLAB screen shot-"+name+" "+title in log(),name
        print("SCENE",name,flush=True)
    scene("lens-home")
    scene("joy-down",.7)
    shot("darkroom","留影手账")
    scene("lens-shot",5)
    shot("private","私人留影")
    scene("lens-hold",1.75)
    shot("hand")
    t._move(lab,"-42.5 75 -15 90 8")
    time.sleep(3)
    shot("one")
    scene("lens-note",1.3)
    shot("entry","写篇日记")
    scene("joy-b",1.1)
    scene("lens-wall",1.2)
    shot("wall","我的相册")
    scene("joy-b",1.0)
    t._move(lab,"-40.5 73 2.5 0 0")
    time.sleep(3)
    scene("lens-selfie",4.5)
    shot("seal","私人留影")
    scene("lens-hold",1.9)
    shot("mirror")
    t._move(lab,"-42.5 75 -15 90 8")
    time.sleep(3)
    shot("corner")
    t._move(lab,"-44.63 75 -11.5 180 0")
    time.sleep(3)
    scene("lens-together",1.4)
    shot("sitters","邀请合影")
    scene("lens-alia",4.5)
    shot("pair","私人留影")
    scene("joy-b",1.2)
    t._move(lab,"-42.5 75 -15 90 8")
    time.sleep(3)
    shot("us")
    print("PASS actual viewer, private map, keyboard form and hand-held picture",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path)
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    pad.run(args,args.client_home,tour,setup=fixture,on_ready=loaded)
