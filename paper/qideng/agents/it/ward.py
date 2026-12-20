"""Independent ordinary player, no operator commands on the wire, scope and cooldown of PvE cover."""
from satchel import *

def wards(lab,actor):
    file=lab.home/"plugins/QidengAgents/partners.sqlite"
    with sqlite3.connect(file.as_uri()+"?mode=ro",uri=True) as db:
        row=db.execute("SELECT wards FROM companion_journal WHERE actor=?",(actor,)).fetchone()
        return row[0] if row else 0

def run(lab,udp):
    try:
        with lab.run():
            p,v=t.enter(lab)
            lab.send("difficulty normal")
            lab.send("gamerule minecraft:natural_health_regeneration false")
            time.sleep(1.6)
            actor=partner(lab,p)[0]
            def toggle(what):
                a=ask(v,"伙伴","我的伙伴")
                b=pick(v,a,"研习与照护","伙伴研习")
                press(v,b,what)
            toggle("开启本次守护")
            p.wait("穿上一件护具")
            supply(lab,p,0,"iron_helmet",1)
            bag(v)
            click(v,81)
            click(v,48)
            close(v)
            assert stored(lab,actor)[:2]==(2,"WEAR")
            assert_items(lab,p,"iron_helmet",0)
            def hit():
                time.sleep(1.35)
                yard.send(lab,'execute at '+p.name+' run summon minecraft:husk ~1 ~ ~ {NoAI:1b,Silent:1b,PersistenceRequired:1b,Invulnerable:1b,Tags:["qd_ward_lab"]}',"Summoned")
                yard.send(lab,"damage "+p.name+" 5 minecraft:mob_attack by @e[tag=qd_ward_lab,limit=1]","Applied|Dealt")
                lab.send("kill @e[tag=qd_ward_lab]")
                time.sleep(.27)
                return yard.send(lab,"data get entity "+p.name+" Health","following").split("data: ")[-1]
            h=hit()
            assert float(h.strip().rstrip("f"))==15 and wards(lab,actor)==0,h
            toggle("开启本次守护")
            p.wait("已开启守护")
            h=hit()
            p.wait("挡下了一部分")
            assert float(h.strip().rstrip("f"))==11 and wards(lab,actor)==1,h
            h=hit()
            assert float(h.strip().rstrip("f"))==6 and wards(lab,actor)==1,h
            toggle("停止守护")
            p.wait("守护已停止")
            print("PASS ward needs owned armor and consent, 20 -> 15 -> 11 -> 6, no second buffer",flush=True)
            depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":run(*t.prepare(yard.base.options()))
