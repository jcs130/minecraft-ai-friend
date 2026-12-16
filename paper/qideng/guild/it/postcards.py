"""Clean views of public architecture on a synthetic world. No private collection or visitors."""
from orchard import argparse,Path,fixture,loaded,t,yard,pad,time
import os

def views(lab,tmp,scene,log):
    assert not (lab.home/"plugins/QidengGuild/hall.qmh").exists()
    scene("joy-connect",1.7)
    def view(name,where,delay=2.3):
        t._move(lab,where)
        time.sleep(delay)
        scene("shot-"+name,1.2)
        assert "QDLAB recorded shot-"+name in log(),name
        print("POSTCARD",name,flush=True)
    yard.send(lab,"gamemode spectator QdCity","Spectator")
    scene("toggle-hud",.7)
    lab.send("weather clear")
    lab.send("time set 1000")
    view("veranda","-36.86 76.00 11.4 163 13",12)
    view("petals","-34.5 76.22 10.2 150 13")
    view("roses","-30.25 86.7 4.60 151 19")
    view("eaves","-47.4 85 6.5 -156 21")
    view("towers","-14 85 11.4 -145 9")
    view("avenue","-9 84 15 164 19")
    view("coast","-51.2 76.0 95.1 29 19",4)
    lab.send("time set 11980")
    view("dusk","-53 72 101.2 40 11",4)
    view("tidal","-80 74 135 228 20")
    view("shore","-45 66 106 89 2")
    view("square","-29 92 22 178 24",6)
    view("spring","-37.5 77 11 164 17")
    lab.send("time set 13000")
    view("lamps","-34 74.5 9 153 7",3)
    view("court","-40 80 10 182 19")
    view("castle","-20 88 14 185 12")
    scene("toggle-hud")
    t._move(lab,"-41 75 -12 0 0")
    yard.send(lab,"gamemode survival QdCity","Survival")
    time.sleep(1.8)

if __name__=="__main__":
    os.environ["QIDENG_TEST_TIDELINE"]="1"
    p=argparse.ArgumentParser()
    p.add_argument("--client-home",type=Path,required=True)
    p.add_argument("--cache",type=Path,required=True)
    p.add_argument("--modern-ysm",type=Path)
    p.add_argument("--accept-eula",action="store_true",required=True)
    args=p.parse_args()
    args.cache=args.cache.resolve(strict=True)
    pad.run(args,args.client_home,views,setup=fixture,on_ready=loaded)
