"""Swim through an actual generated shipwreck on the pinned lab seed, leaving all blocks intact."""
from routes import *


def swim(lab,p,v):
    artificial(lab)
    yard.send(lab,"effect give QdCity minecraft:water_breathing 150 1 true","Applied|Gave")
    sign(v,"荒野手记","失落航线")
    travel(lab,p.name,(961,66,-527))
    time.sleep(2)
    still=field(lab,0)
    assert not still["cells"]
    # Verify the natural hull before entering. The laboratory reads only the fixed synthetic chunk.
    yard.send(lab,"execute if block 961 53 -524 minecraft:jungle_planks","Test passed")
    pos=[(961,56,-527),(961,56,-514),(967,56,-514),(967,56,-527)]
    travel(lab,p.name,pos[0])
    time.sleep(.8)
    for a,b in zip(pos,pos[1:]):line(p,a,b,velocity=1.78,ground=False)
    f=field(lab,1,12)
    assert f["survey"].startswith("minecraft:shipwreck@") and len(f["cells"])>=4
    assert f["seconds"]>=12 and f["metres"]>=16 and len(f["sections"])>=1
    print("PASS actual shipwreck without block edits",f["metres"],"metres",f["seconds"],"seconds",len(f["cells"]),"zones",flush=True)
    travel(lab,p.name,(-44,75,-14))
    press(v,current(v),"签收报酬")
    v.page("闻潮的回信")
    assert saved(lab)[0]["repeat"]=={"shipwreck_lost_log":1}
    print("PASS surface did not count, natural shipwreck and onward lead",flush=True)


if __name__=="__main__":local(swim)
