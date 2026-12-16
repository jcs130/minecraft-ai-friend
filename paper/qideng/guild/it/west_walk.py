"""On-foot arrival through the original protocol. Only the isolated synthetic account is used."""
import math
from expeditions import *
from market import ask


class RouteView(t.View):
    turns=("广场西口","西街路口","东阶下口","东阶上口","公会门前","公会大厅","文书柜台",
           "花坛西侧","西街报亭","铜灯阶南口","上塔石阶","铜灯中台","塔前长廊","工坊通道","试炼前庭","集合平台")

    def __init__(self,p):
        self.routes=[]
        super().__init__(p)

    def observe(self,ident,buf):
        if self.peer.phase=="play" and len(buf.getbuffer())<230:
            raw=buf.getvalue()[buf.tell():]
            if "◆ ".encode() in raw and " 格 · 高度 ".encode() in raw:
                for turn in self.turns:
                    if (" · "+turn+" ").encode() in raw:
                        self.routes.append(turn)
                        break
        return super().observe(ident,buf)


def pos(lab):
    line=yard.send(lab,"data get entity QdCity Pos","entity data: \\[")
    return tuple(float(x.strip().rstrip("d")) for x in re.search(r"entity data: \[(.*?)\]",line)[1].split(","))


def turn(p,at,yaw,pitch=0,ground=True):
    p._guard()
    p._send(0x1f,struct.pack(">dddffB",*at,yaw,pitch,int(ground)))
    p._send(0x0d)
    time.sleep(.055)


def leg(lab,p,x,z,stairs=False):
    a=pos(lab)
    steps=math.ceil(math.hypot(x-a[0],z-a[2])/.16)
    yaw=math.degrees(math.atan2(a[0]-x,z-a[2]))
    for i in range(1,steps+1):
        u=a[0]+(x-a[0])*i/steps
        w=a[2]+(z-a[2])*i/steps
        y=71+min(8,max(0,1+math.floor((-u+.30-23)*2)))*.5 if stairs else a[1]
        if stairs=="north":
            y=75+.5*(min(14,max(0,1+math.floor((-w+.3-27)*2)))+
                     min(18,max(0,1+math.floor((-w+.3-35)*2))))
        turn(p,(u,y,w),yaw)
    time.sleep(.28)
    expected=(x,91 if stairs=='north' else 75 if stairs else a[1],z)
    got=pos(lab)
    print("WALK",expected,got,flush=True)
    assert math.dist(expected,got)<.18


def arrival(lab,p,v):
    time.sleep(2.1)
    start=pos(lab)
    print("SPAWN",start,flush=True)
    turn(p,start,95,30)
    time.sleep(.5)
    p._send(0x29,b"\x07"+bytes(9)+b"\x02")
    page=v.page("行旅手册")
    press(v,page,"任务指引")
    press(v,v.page("任务指引"),"冒险者公会")
    panel=v.page("冒险者公会")
    print("HOME",[k["label"]["text"] for k in panel["actions"]],flush=True)
    press(v,panel,"指向公会")
    p.wait("路签")
    print("PASS signpost",flush=True)
    assert math.dist(start,(.5,71,.5))<.1
    leg(lab,p,-12.5,.5)
    for z,tag,title in ((3.5,"qd_gate_paper","每日五时换刊"),(-2.5,"qd_gate_guild","冒险者公会")):
        leg(lab,p,-12.5,z)
        turn(p,pos(lab),90,-8)
        time.sleep(.65)
        v.window.click(p,t._single(lab,tag),False)
        page=v.page(title)
        print("PASS roadside",title,flush=True)
    assert not any(a["serialStory"]["pages"] for a in saved(lab))
    leg(lab,p,-12.5,.5)
    leg(lab,p,-19.5,.5)
    leg(lab,p,-19.5,-6.5)
    leg(lab,p,-22.5,-6.5)
    leg(lab,p,-27.5,-6.5,stairs=True)
    leg(lab,p,-39.5,-6.5)
    leg(lab,p,-39.5,-14.5)
    leg(lab,p,-43.5,-14.5)
    time.sleep(1.4)
    p.say("阿莉娅，那封信呢")
    choices=v.page("七盏归灯")
    press(v,choices,"认绳结")
    page=v.page("指向报亭")
    r=saved(lab)[0]["serialStory"]
    assert r["first"]==1 and r["part"]==1 and len(r["pages"])==1
    print("PASS first letter from original spawn, no player command or teleport after authentication",flush=True)
    press(v,page,"指向报亭")
    p.wait("路签 · 西街报亭")
    leg(lab,p,-39.5,-14.5)
    leg(lab,p,-39.5,-6.5)
    leg(lab,p,-51.5,-6.5)
    leg(lab,p,-51.5,-11.5)
    turn(p,pos(lab),90,10)
    time.sleep(.9)
    v.window.click(p,t._single(lab,"qd_issue_read"),False)
    press(v,v.page("翻到那一夜"),"翻到那一夜")
    v.page("七盏归灯")
    assert len(saved(lab)[0]["serialStory"]["pages"])==2
    p._send(0x29,b"\x07"+bytes(9)+b"\x02")
    press(v,v.page("行旅手册"),"任务指引")
    press(v,v.page("任务指引"),"冒险者公会")
    press(v,v.page("冒险者公会"),"试炼塔")
    press(v,v.page("指引方向"),"指引方向")
    p.wait("路签 · 祁岳")
    leg(lab,p,-51.5,-25.5)
    leg(lab,p,-48.5,-25.5)
    leg(lab,p,-48.5,-44.5,stairs="north")
    leg(lab,p,-48.5,-59.5)
    leg(lab,p,-41.5,-59.5)
    leg(lab,p,-41.5,-65.5)
    station=ask(v,"祁岳","试炼塔怎么走","集合")
    yard.require_count(lab,"@e[tag=qd_cloud_gate]",0)
    print("TURNS",list(dict.fromkeys(v.routes)),flush=True)
    assert {"广场西口","西街路口","公会大厅","花坛西侧","铜灯中台","工坊通道"}.issubset(v.routes)
    print("PASS newsstand testimony, workshop passage, 16 stair rises, tower clerk",flush=True)
    return station


def main():
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            p=yard.base.Citizen(lab,"QdCity")
            v=RouteView(p)
            p.start()
            p.wait("首次 /register")
            p.register()
            p.wait("验证通过",20)
            p.wait("栖灯手册")
            arrival(lab,p,v)
            end=pos(lab)
            depart(lab,p,0)
            time.sleep(.6)
            other=yard.base.Citizen(lab,"QdCity")
            t.View(other)
            other.start()
            other.wait("首次 /register")
            other.login()
            other.wait("验证通过",20)
            other.wait("栖灯手册")
            time.sleep(1.1)
            assert math.dist(pos(lab),end)<.18
            depart(lab,other,0)
            print("PASS same account reconnected at tower",flush=True)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)


if __name__=="__main__":main()
