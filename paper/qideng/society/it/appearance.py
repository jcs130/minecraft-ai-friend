"""Collect only the NPC metadata under test in a disposable Lab for the matching client codec."""
from pathlib import Path
import sys

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as t
from village import yard


def main():
    args=yard.base.options()
    lab,udp=t.prepare(args)
    try:
        with lab.run():
            p,view=t.enter(lab)
            samples={}
            original=view.check_face
            def record(uid,key,custom):
                original(uid,key,custom)
                raw=view.faces[view.window.entities[uid]]
                assert ("qd_"+key).encode() in raw and len(raw)<1024
                samples[("folk-" if custom else "base-")+key]=raw
            view.check_face=record
            view.pack(True)
            found=t.villagers(lab,p,view,True)
            yard.command(p,"go","驿站抵达 · 百工渡")
            yard.until(lab,yard.active,25,"all seven workers")
            for key in ("flag","sheep","ward","smith","armor","cleric","fletch"):
                found[key]=t._single(lab,"qd_pier_"+key)
                view.check_face(found[key],key,True)
            t.cmd(p,"pack off","已恢复原版人物")
            for key in ("flag","sheep","ward","smith","armor","cleric","fletch"):
                view.check_face(found[key],key,False)
            for style,x,y,_ in t.TOWNS:
                t._move(lab,f"{x+.5} {y} 18.5")
                t._settled(lab,x,False)
                for key in [f"r{4*style+j+1:02d}" for j in range(4)]+[f"s{style}{j}" for j in range(5)]:
                    view.check_face(found[key],key,False)
            assert len(found)==34 and len(samples)==68
            yard.detach(lab,p)
        folder=lab.home/"folk-client-check"
        folder.mkdir()
        for kind,data in samples.items():
            (folder/(kind+".bin")).write_bytes(data)
        print("PASS 68 synthetic resident metadata packets for client check",folder,flush=True)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)

if __name__=="__main__":
    main()
