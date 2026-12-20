"""Real client ticks, checkpoints, return and structure identities in synthetic worlds only."""
from dispatch import *
import math


def transfer(lab,p,realm,x,y,z):
    assert lab.home.name.startswith("qd-") and p.name=="QdCity"
    yard.send(lab,f"execute in minecraft:{realm} run tp QdCity {x+.5} {y} {z+.5}","Teleported",45)
    time.sleep(1.3)
    p._guard()
    p._send(0x2c)
    p._send(0x0d)


def line(p,a,b,*,velocity=3.45,ground=True):
    distance=math.dist(a,b)
    n=math.ceil(distance/velocity/.055)
    yaw=math.degrees(math.atan2(a[0]-b[0],b[2]-a[2]))
    p._guard()
    p._send(0x0d)
    for i in range(1,n+1):
        if i%20==0:p.check()
        pos=[a[j]+(b[j]-a[j])*i/n for j in range(3)]
        p._send(0x1f,struct.pack(">dddffB",pos[0]+.5,pos[1],pos[2]+.5,yaw,0.,int(ground)))
        p._send(0x0d)
        time.sleep(.055)


def flat(lab,realm,x,z,last,y,width=4):
    assert lab.home.name.startswith("qd-")
    base=f"execute in minecraft:{realm} run "
    yard.send(lab,base+f"forceload add {x-1} {z-1} {last+1} {z+width}","Marked|already marked")
    for end in ((x-1,z-1),(last+1,z+width)):
        for i in range(60):
            reply=yard.send(lab,base.removesuffix("run ")+f"if loaded {end[0]} {y} {end[1]}","Test passed|Test failed")
            if "Test passed" in reply:break
            time.sleep(.3)
        else:raise AssertionError("isolated terrain still loading")
    for lo,hi,kind in ((y-1,y-1,"stone"),(y,y+2,"air")):
        yard.send(lab,base+f"fill {x-1} {lo} {z-1} {last+1} {hi} {z+width} {kind}","filled|No blocks were filled")


def nether(lab,p,v,spell):
    artificial(lab)
    realm="the_nether"
    level=1 if spell else 0
    if not spell:sign(v,"红门与星岛","绯红林海")
    flat(lab,realm,3,6,159,108)
    if not spell:
        yard.send(lab,"execute in minecraft:the_nether run fillbiome 1 104 1 159 110 11 crimson_forest","Set|biome")
    transfer(lab,p,realm,3,108,6)
    time.sleep(2)
    # Neither a teleport nor remaining stationary earns new distance.
    assert "0 格   0 秒" in str(current(v)["body"])
    line(p,(3,108,6),(98,108,6))
    if not spell:line(p,(98,108,6),(155,108,6))
    f=field(lab,level+1,10)
    assert f["metres"]>=(64 if spell else 128) and f["seconds"]>=(20 if spell else 30)
    if not spell:assert f["biomes"]==["minecraft:crimson_forest"]
    print("PASS actual",realm,f["metres"],"metres",f["seconds"],"seconds",len(f["cells"]),"zones",flush=True)
    transfer(lab,p,"overworld",-44,75,-14)
    field(lab,level+2)
    press(v,current(v),"签收报酬")
    v.page("回信")
    yard.send(lab,"execute in minecraft:the_nether run forceload remove all","Unmarked|Removed")
    assert (("star_master" in saved(lab)[0]["lessons"])==spell)
    print("PASS real dimensional return and one reward",flush=True)


if __name__=="__main__":local(lambda lab,p,v:nether(lab,p,v,False))
