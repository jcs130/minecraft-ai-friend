"""Mouse counterpart of the controller run. Uses actual widget coordinates and SDL left click."""
import argparse
from pathlib import Path
from pad import t, run
from chapters import visit


def test(lab,tmp,scene,log):
    def shot(key,title):
        scene('shot-'+key,.85)
        assert 'QDLAB screen shot-'+key+' '+title in log(),(key,title)
    lab.send("weather clear")
    lab.send("time set 2000")
    t._move(lab,"0.5 71 19.5")
    t._settled(lab,0,False)
    visit(lab,"r01")
    scene("bio")
    shot("mousebio","灯河百相")
    scene("folio-skill")
    shot("mouseskill","灯河百相")
    scene("turn-quest")
    shot("mousejobs","灯河百相")
    scene("exit")
    scene("handbook")
    shot("mousehub","栖灯云城")
    scene("go-guide")
    shot("mouseroad","任务指引")
    scene("task-map")
    shot("mouseroute","任务指引  ·  杉岚宿驿站")
    scene("exit")
    print("PASS mouse native widgets for profile, skills, quests, handbook, guide, route",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--cache",type=Path,required=True)
    parser.add_argument("--client-home",type=Path,required=True)
    parser.add_argument("--accept-eula",action="store_true",required=True)
    args=parser.parse_args()
    args.modern_ysm=None
    args.cache=args.cache.resolve(strict=True)
    run(args,args.client_home,test)
