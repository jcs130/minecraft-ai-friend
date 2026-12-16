"""On a new localhost world only, replay five funded days through the actual building worker.
Only the offline test harness advances the calendar and supplies missing material. No live flags.
"""
from keepsake_it import fixture,loaded,t,yard
from harbor_cases import tools
from tide import phase,expect
from pathlib import Path
import argparse,os,sys,tempfile,time
import pad
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"port"))
from verify_quay import verify

def staged(args):
    os.environ["QIDENG_TEST_TIDELINE"]="1"
    lab,udp=fixture(args)
    assert lab.home.name.startswith("qd-") and lab.home.parent.resolve()==args.cache.resolve()
    print("SEASONS",lab.home.name,flush=True)
    with tempfile.TemporaryDirectory(prefix="tide-") as d:
        java=tools(args.cache,d)
        chart=Path(d)/"chart.tsv"
        with chart.open("wb") as stream:java("Chart","dump",output=stream)
        for number in range(6):
            if number:
                assert lab.proc.poll()!=None
                java("HarborCases",lab.home,str(number))
            with lab.run():
                loaded(lab)
                state=expect(lab,lambda h:h["built"]==number and h["building"]==-1,40)
                assert not state["stores"]
                yard.send(lab,"save-all flush","Saved the game",45)
                time.sleep(.7)
            if number==0:(lab.home/"synthetic.quay").write_text("synthetic","ascii")
            verify(lab.home/"lab/dimensions/minecraft/overworld",chart,number,True)
    t.clean(lab)
    print("PASS five later starts, same permits and blueprint, all funded phases",flush=True)
    return lab,udp

def preview(lab,tmp,scene,log):
    scene("joy-connect",1.6)
    def shot(name,pos=None,d=2):
        if pos:t._move(lab,pos)
        time.sleep(d)
        scene("shot-"+name,1.1)
        assert "QDLAB recorded shot-"+name in log()
        print("SCENE",name,flush=True)
    lab.send("weather clear")
    lab.send("time set 1100")
    shot("pier","-39.64 64 107.5 0 -3",16)
    scene("world-events")
    shot("worldcard")
    scene("joy-b")
    scene("world-harbor")
    shot("harborcard")
    scene("joy-b")
    shot("reefgate","-69.43 64 108 0 -5")
    yard.send(lab,"gamemode spectator QdCity","Spectator")
    shot("seacoast","-74 91 90 -35 32",5)
    shot("breakwater","-51 77 138 131 25")
    shot("market","-39.5 68 116.5 -67 11")
    shot("inn","-38 68 117 49 5")
    shot("teahouse","-35 70 148 -48 16")
    shot("tall","-58 78 135 -46 4")
    lab.send("time set 13700")
    shot("evening","-67 82 164 -133 20",3)
    shot("beacon","-22 74 171 133 0")
    t._move(lab,"-40.5 64 106.5 0 0")
    yard.send(lab,"gamemode survival QdCity","Survival")
    time.sleep(2)

if __name__=="__main__":
    if "--client-home" in sys.argv:
        p=argparse.ArgumentParser()
        p.add_argument("--cache",type=Path,required=True)
        p.add_argument("--client-home",type=Path,required=True)
        p.add_argument("--modern-ysm",type=Path)
        p.add_argument("--accept-eula",action="store_true",required=True)
        args=p.parse_args()
        args.cache=args.cache.resolve(strict=True)
        pad.run(args,args.client_home,preview,setup=staged,on_ready=loaded)
    else:
        args=yard.base.options()
        staged(args)
