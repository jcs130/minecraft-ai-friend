"""Real body identity, cross-profession handoff, prior choice and private sequel persistence."""
from market import *
import chapters
import hashlib
from zipfile import ZipFile


def opening(args):
    # The city ordinarily chooses a different first job on some calendar dates.
    # Request only the initial project, in the new test directory before the server's first start.
    lab,udp=prepare(args)
    root=lab.home.resolve(strict=True)
    folder=root/"plugins/QidengGuild"
    if not re.fullmatch(r"qd-[a-z_0-9-]{8}",root.name) or root.parent!=args.cache.resolve() or folder.resolve()!=folder:
        raise ValueError("fresh lab only")
    target=folder/"guild.sqlite"
    target.touch(exist_ok=False)
    with sqlite3.connect(target) as db:
        db.execute("create table guild_v1(actor text primary key,data text not null)")
        db.execute("insert into guild_v1 values('town',?)",(json.dumps({"mandate":"lantern"}),))
    db.close()
    print("FIXTURE initial lantern mandate only",flush=True)
    return lab,udp


def step(lab,v,who,label,expected="往来书"):
    def meet():
        if who[0]=="s":
            tag=f"qd_worker_{who[1]}_{who[2]}"
            yard.send(lab,f"execute at @e[tag={tag},limit=1] run tp QdCity ~ ~ ~","Teleported QdCity")
        else:visit(lab,who)
    meet()
    data=(ROOT/"society/src/main/resources/people.yml").read_text("utf8")
    name=re.search(r'^  - "'+who+r"\|([^|]+)",data,re.M)[1]
    before=saved(lab)[0]["active"]["r03"]
    assert before["steps"][before["position"]]["target"]==who
    dialog=ask(v,name,"我回来了","往来书")
    press(v,dialog,label)
    result=v.page("")
    if "这一步替你留着" in str(result):
        assert "回到身边再看" in str(result["actions"])
        assert saved(lab)[0]["active"]["r03"]==before
        if label=="确认交给":assert "没有收取物品" in str(result)
        meet()
        press(v,result,"回到身边再看")
        press(v,v.page(label),label)
        result=v.page(expected)
        print("PASS new confirmation for first letter",who,flush=True)
    assert expected in str(result["title"]),str(result["title"])
    current=saved(lab)[0]["active"].get("r03")
    if before["position"]+1==len(before["steps"]):assert current is None
    else:assert current["position"]==before["position"]+1,(who,current["position"],result["body"])
    return result


def episode(lab,p,v,*,walk_away=False):
    lab.send("weather clear")
    lab.send("time set 1000")
    artificial(lab)
    here(lab,p,0)
    visit(lab,"r03")
    press(v,ask(v,"雨笺"),"读信")
    choices=v.page("选一条路")
    assert "追查旧账" in str(choices) and "替他补一句话" in str(choices)
    if walk_away:
        travel(lab,p.name,(-40,75,-12))
        press(v,choices,"替他补一句话")
        paused=v.page("回到身边再看")
        p.wait("还没签下这封信")
        assert "带我认路" in str(paused) and not any(u["active"] for u in saved(lab))
        visit(lab,"r03")
        press(v,paused,"回到身边再看")
        fresh=v.page("选一条路")
        assert "追查旧账" in str(fresh["actions"])
        press(v,choices,"追查旧账")
        time.sleep(.4)
        assert v.pages.empty() and not any(u["active"] for u in saved(lab))
        print("PASS missed signature, returned, fresh choice still required",flush=True)
        choices=fresh
    press(v,choices,"追查旧账")
    v.page("找山栀")
    press(v,choices,"替他补一句话")
    time.sleep(.4)
    assert v.pages.empty() and saved(lab)[0]["active"]["r03"]["branch"]==1
    step(lab,v,"r04","听山栀说")
    give(lab,"paper",4)
    step(lab,v,"s01","确认交给")
    assert amount(lab,"paper")==0
    print("PASS personal letter frozen at step 3 after first handover",flush=True)


def continue_story(lab,p,v):
    here(lab,p,0)
    lab.send("time set 1000")
    step(lab,v,"s03","听江舟说")
    give(lab,"ink_sac",2)
    done=step(lab,v,"r03","确认交给","灯下归档")
    assert amount(lab,"ink_sac")==0
    u=saved(lab)[0]
    assert u["chaptersRead"]["r03"]==1 and not u["active"] and u["pocket"]["EMERALD"]==3
    assert town(lab)["journeys"]==1 and u["memories"]["r03"]=="追查旧账"
    press(v,done,"读下一封")
    seq=v.page("第2回")
    assert "追查旧账" in str(seq["body"]) and "探路" in str(seq["actions"])
    press(v,seq,"探路")
    v.page("往来书")
    u=saved(lab)[0]
    a=u["active"]["r03"]
    assert a["branch"]==2 and a["situation"]==town(lab)["situation"]
    assert len(a["steps"])>=6 and any(s["type"]=="gate" for s in a["steps"])
    print("PASS joined residents, civic receipt and personal sequel",a["situation"],len(a["steps"]),flush=True)
    visit(lab,"r01")
    assert "听听前情" in str(ask(v,"木槿")["actions"])
    chapters.read(lab,v,chapters.STORIES[0])
    visit(lab,"r01")
    press(v,ask(v,"木槿","还有什么委托吗"),"读信")
    seq=v.page("第七码头没有船")
    press(v,seq,"追查逆行")
    expected="s04" if chapters.STORIES[0][-1]=="河岸的新叶" else "r02"
    v.page("往来书")
    a=saved(lab)[0]["active"]["r01"]
    assert a["steps"][0]["target"]==expected and a["cause"]
    print("PASS old narrative continued with actor",expected,flush=True)


def check_marks(folder):
    first=(folder/"districts.installed").read_bytes()
    assert (folder/"east-steps.installed").read_bytes()==first
    assert not list(folder.glob("*.once"))
    return first


def main():
    priors={"qd18a":"9a3af627201ae37f85102f64d8ed37cf996e083836ffdeaf80de3de4995d5138",
            "qd18b":"a192731024823cc83823204912625241ff27884fbd793c5fd9379a92aff973c7"}
    upgrade=next((key for key in priors if "--from-"+key in sys.argv),None)
    if upgrade:sys.argv.remove("--from-"+upgrade)
    args=yard.base.options()
    lab,udp=opening(args)
    assert lab.home.resolve().parent==args.cache and lab.home.name.startswith("qd-")
    folder=lab.home/"plugins/QidengGuild"
    jar=folder.parent/"qideng-guild.jar"
    try:
        if upgrade:
            current=jar.read_bytes()
            with ZipFile(ROOT/f"cloud/release/qideng-paper-26.3-{upgrade}.zip") as release:
                prior=release.read("plugins/qideng-guild.jar")
            assert hashlib.sha256(prior).hexdigest()==priors[upgrade]
            assert prior!=current
            jar.write_bytes(prior)
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            episode(lab,p,v,walk_away=True)
            depart(lab,p,0)
            yard.send(lab,"save-all flush","Saved the game",65)
        first=saved(lab)[0]["active"]["r03"]
        if upgrade:
            stamp=check_marks(folder)
            jar.write_bytes(current)
        with lab.run():
            loaded(lab)
            if upgrade:
                assert check_marks(folder)==stamp
                log=(lab.home/"logs/latest.log").read_text("utf8")
                assert "ATLAS installed=" not in log and "WEST steps=" not in log
                print(f"PASS {upgrade} jar-only upgrade, both map receipts unchanged",flush=True)
            p,v=t.enter(lab,again=True)
            assert saved(lab)[0]["active"]["r03"]==first
            print("PASS restart preserved exact signed steps, receipts and settlement",flush=True)
            continue_story(lab,p,v)
            depart(lab,p,0)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
