"""Render the display in a disposable client. The private collection stays with the operator."""
import argparse,time
from pathlib import Path
from keepsake_it import fixture,loaded,t,yard
import pad

def tour(lab,tmp,scene,log):
    scene("joy-connect",2)
    def shot(name,where,delay=1.7):
        t._move(lab,where)
        time.sleep(delay)
        scene("shot-"+name,1.12)
        assert "QDLAB recorded shot-"+name in log(),name
        print("SCENE",name,flush=True)
    lab.send("weather clear")
    lab.send("time set 1000")
    shot("albumwall","-42.5 75 -15 90 8",7.5)
    scene("guild-metrics",.3)
    scene("guild-memories",1.7)
    scene("joy-down",.55)
    scene("shot-mementos",1.2)
    assert "QDLAB screen shot-mementos 我的相册" in log()
    scene("joy-b",1.1)
    scene("guild-west",1.1)
    scene("shot-guildhost",1.0)
    scene("joy-b",1.1)
    scene("guild-board",1.1)
    scene("shot-guilditems",1.0)
    scene("joy-b",1.1)
    shot("petaldoor","-40.5 73 -1 177 -15")
    shot("sakurapond","-37.51 76 10.42 163 22")
    shot("stillwater","-35.53 74 9.72 153 26")
    shot("walk","-39.50 73 5.5 180 -3")
    shot("vernissage","-44.50 75 6.5 0 -8")
    lab.send("time set 15800")
    lab.send("weather rain")
    shot("sakurastorm","-36.51 75 10.32 164 11",6)
    lab.send("time set 1100")
    lab.send("weather clear")
    yard.send(lab,"gamemode spectator QdCity","Spectator")
    shot("pinkroof","-28.5 88 3.6 146 21",8)
    shot("sakuragate","-36.86 76.00 11.4 163 13",3)
    t._move(lab,"-44.5 75 -13.5 89 8")
    yard.send(lab,"gamemode survival QdCity","Survival")
    time.sleep(2.0)
    print("PASS controlled client, portrait and original hall, pond, evening, display and daytime roof",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--modern-ysm",type=Path)
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.cache=args.cache.resolve(strict=True)
    pad.run(args,args.client_home,tour,setup=fixture,on_ready=loaded)
