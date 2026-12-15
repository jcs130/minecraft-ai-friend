"""Windows offscreen, synthetic account, real resource pack accept and decline. No live-launcher files."""
from build_city import prepare, loaded, t, yard
from pathlib import Path
import argparse
import sys
import time
import re
import render_lab as g


def output(*a):
    print(*a,flush=True)


def gallery(args,lab):
    """Replay an already completed fixture without copying a server database or account."""
    import hashlib,json,sqlite3,uuid
    old=args.cache/args.completed
    if not re.fullmatch(r"qd-[a-z_0-9]+",args.completed) or old.resolve().parent!=args.cache or old.is_symlink():
        raise ValueError("lab only")
    key=str(uuid.UUID(bytes=hashlib.md5(b"OfflinePlayer:QdCity").digest(),version=3))
    path=(old/"plugins/QidengGuild/guild.sqlite").resolve(strict=True)
    if not path.is_relative_to(old.resolve()):raise ValueError("lab only")
    with sqlite3.connect(path.as_uri()+"?mode=ro",uri=True) as data:
        row=data.execute("select data from guild_v1 where actor=?",(key,)).fetchone()
        story=json.loads(row[0])["serialStory"]
        assert story["chapter"]==8 and len(story["pages"])==35
        lights=json.loads(data.execute("select data from guild_v1 where actor='town'").fetchone()[0])["lamps"]
        assert all(lights.get("chapter"+str(i))==1 for i in range(1,8))
    data.close()
    target=lab.home/"plugins/QidengGuild/guild.sqlite"
    if target.exists() or not lab.home.name.startswith("qd-") or lab.home.resolve().parent!=args.cache:
        raise ValueError("new lab only")
    target.touch(exist_ok=False)
    with sqlite3.connect(target) as db:
        db.execute("create table guild_v1(actor text primary key,data text not null)")
        db.execute("insert into guild_v1 values(?,?)",(key,json.dumps({"serialStory":story})))
        db.execute("insert into guild_v1 values(?,?)",("town",json.dumps({"lamps":lights})))
    db.close()


def tour(lab,p,scene,stand):
    from expeditions import SITES,saved
    from market import give,visit
    import math
    stand("112.5 78 18.5 0 0")
    t._settled(lab,112,False)
    visit(lab,"r10")
    give(lab,"emerald",6)
    scene("guild-baker")
    scene("shot-baker")
    scene("guild-bread")
    scene("shot-rate")
    scene("guild-buy")
    scene("shot-receipt")
    scene("guild-parcel")
    scene("shot-parcel")
    scene("guild-see")
    scene("shot-lamp")
    assert saved(lab)[0]["active"]["r10"]["relay"]["recipient"]=="r09"
    scene("exit")
    lab.send("gamemode spectator QdCity")
    lab.wait("Spectator")
    yard.send(lab,"effect give QdCity minecraft:night_vision infinite 0 true","Applied|Gave")
    lab.send("time set 4500")
    # Authored pillars often occupy the diagonal between a spawn and the centre.
    # Use an open aisle for the closed rooms and show the route for outdoor sites.
    angles={
        "rooma":(-2,1,7,0,0,10),"roomb":(2,1,8,0,0,11),"roomc":(2,.28,6,0,0,5),
        "roomd":(-17,15,10,-3,-3,33),"roome":(-2,1,7,0,0,10),
        "roomf":(20,12,14,0,-15,21),"roomg":(-7,1,2,0,0,8),
        "roomh":(2,1,7,0,0,9),"roomi":(-7,.7,2,0,0,8),"roomj":(2,.8,7,0,0,9),
        "roomk":(-13,13,-16,9,3,27),"rooml":(-25,23,26,-11,-6,34),
        "roomm":(-2,1,7,0,0,12),"roomn":(13,10,14,-6,-9,21),
        "roomo":(-7,1,2,0,0,8),
    }
    def chamber(r,shot):
        x,y,z=r["center"]
        dx,dy,dz,tx,tz,pitch=angles.get(shot,(8,1.1,7,0,0,6))
        yaw=-math.degrees(math.atan2(tx-dx,tz-dz))
        stand(f"{x+dx+.5:.2f} {y+dy:.2f} {z+dz+.5:.2f} {yaw:.2f} {pitch}")
        time.sleep(1.7)
        scene("shot-"+shot,1)
    for key,num in [("moss",1),("ice",3),("stop",7),("chime",10),("summit",15)]:
        chamber(SITES[0]["rooms"][num-1],"tower"+key)
    for i,site in enumerate(SITES[1:]):
        chamber(site["rooms"][-1],"room"+chr(97+i))
    output("PASS synthetic game client, actual optional receipt and spectator survey of 15 sites, five tower floors")


def trial():
    parser=argparse.ArgumentParser()
    parser.add_argument('--client-home',type=Path,required=True)
    parser.add_argument('--cache',type=Path,required=True)
    parser.add_argument('--accept-eula',required=True,action='store_true')
    parser.add_argument('--expeditions',action="store_true",help="record synthetic bakery receipt and 15 spectator visits")
    parser.add_argument('--completed',help='isolated successful homecoming test name to replay archive')
    args=parser.parse_args()
    args.cache=args.cache.resolve()
    tmp=g.prep(args.client_home,args.cache)
    lab,udp=prepare(args)
    if args.completed:gallery(args,lab)
    def log():return (tmp/'client-lab.log').read_text('utf-8',errors='replace')
    def wait(match,delay=14):
        limit=time.monotonic()+delay
        while time.monotonic()<limit:
            if re.search('QDLAB '+match,log()):return
            if p.poll() is not None:raise RuntimeError(('closed',p.returncode))
            time.sleep(.25)
        raise TimeoutError(match)
    titles={
        **{"shot-scroll"+str(i):"证词" for i in range(1,8)},
        "shot-journey":"七盏归灯","shot-duty":"今日轮值","shot-contents":"章节目录",
        "shot-hall":"冒险者公会","shot-bare":"冒险者公会","shot-offers":"公会交易板",
        "shot-notes":"街坊来信","shot-north":"试炼塔","shot-voice":"冒险者公会",
    }
    def scene(name,delay=1.4):
        path=tmp/'scene.lab'
        assert not path.exists()
        matches=len(re.findall('QDLAB accepted '+re.escape(name)+r'\b',log()))
        f=tmp/'scene.tmp';f.write_text(name,'ascii');f.rename(path)
        stop=time.monotonic()+12
        while len(re.findall('QDLAB accepted '+re.escape(name)+r'\b',log()))<=matches:
            if p.poll() is not None: raise RuntimeError(('closed',p.returncode,name))
            if time.monotonic()>stop: raise TimeoutError(name)
            time.sleep(.1)
        if name.startswith('shot-'):
            wait('recorded '+name)
            assert (tmp/'screenshots'/(name+'.png')).is_file()
            if name in titles:
                assert any("QDLAB screen "+name+" " in line and titles[name] in line for line in log().splitlines()),name
            output(re.search('QDLAB '+name+' actors=.*',log()).group(0))
        time.sleep(delay)

    def stand(coordinates):
        yard.send(lab,"tp QdCity "+coordinates,"Teleported QdCity")
        time.sleep(3)

    try:
        with lab.run():
            loaded(lab)
            yard.base.voice.check_udp(lab.proc.pid,udp)
            p=g.start(tmp,args.client_home,lab.port)
            try:
                wait("joined",110)
                time.sleep(3)
                yard.send(lab,"commonscheck","COMMONS ready=true verified=1 basic=1 unsafe=0")
                lab.send("weather clear")
                lab.send("time set 2300")
                lab.send("effect give QdCity minecraft:resistance infinite 4 true")
                if args.expeditions:
                    tour(lab,p,scene,stand)
                else:
                    stand("-40.5 75 -15.5 0 10")
                    scene("off",4)
                    scene("guild-west")
                    scene("shot-bare")
                    scene("exit")
                    assert t.stats(lab)["packs"]==0
                    scene("on",1)
                    t.until(lab,lambda k:k["packs"]==1,"real pack accepted",78)
                    time.sleep(3)
                    stand("-43.5 75 -14.5 0 12")
                    scene("shot-gamealia")
                    scene("guild-letters")
                    scene("shot-voice")
                    scene("exit")
                    for action,shot in [("guild-west","hall"),("guild-board","offers"),("guild-notes","notes")]:
                        scene(action)
                        scene("shot-"+shot)
                        scene("exit")
                    scene("guild-daily")
                    scene("shot-duty")
                    scene("exit")
                    scene("guild-west")
                    scene("guild-serial")
                    scene("shot-journey")
                    if args.completed:
                        scene("guild-archive")
                        for i in range(1,8):
                            scene("guild-index")
                            if i==1:scene("shot-contents")
                            scene("book"+str(i))
                            scene("shot-scroll"+str(i))
                    scene("exit")
                    stand("-39.5 91 -64.5 180 10")
                    scene("shot-gamekeeper")
                    scene("guild-trial")
                    scene("shot-north")
                    scene("exit")
                    stand("-39.5 73 4.5 180 -14")
                    scene("shot-gamedoor")
                    stand("-50.15 75 -12.1 90 4")
                    scene("shot-gameboard")
                    stand("-51.5 75 -12.5 180 -20")
                    scene("shot-gamesteps")
                    stand("-50.65 75 -19.4 -156 -15")
                    scene("shot-gamearch")
                    yard.require_count(lab,"@e[tag=qd_serial_light]",7)
                    if args.completed:
                        lab.send("execute as @e[tag=qd_serial_light] run data get entity @s block_state")
                        for _ in range(7):
                            state=lab.wait("has the following entity data",12)
                            assert "minecraft:lantern" in state and "soul_lantern" not in state,state
                        output("PASS seven actual warm lamps")
                    lab.send("gamemode spectator QdCity")
                    lab.wait("Spectator")
                    stand("-24 109 -1.5 157 32")
                    scene("shot-gamewest")
                    lab.send("time set 13500")
                    stand("-66.5 99 -14.5 -135 24")
                    scene("shot-gamelights")
                assert "Failed to load font" not in log()
            finally:
                code=g.stop(p,tmp)
                output("client",code,[l[l.index("QDLAB"):] for l in log().splitlines() if "QDLAB" in l][-5:])
            assert code==0
            yard.send(lab,"list","There are 0 of a max",20)
            yard.send(lab,"save-all flush","Saved the game",50)
        t.clean(lab)
        output("PASS GUI",tmp.name,lab.home.name)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":trial()
