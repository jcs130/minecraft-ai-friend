"""Two verified visitors, a private notebook and the same original letter under different civic outcomes."""
import hashlib
from zipfile import ZipFile
from apprentice import start, session, stand, overnight, opening
from bulletin import go
from market import *


def writer(lab):
    who=[u for u in saved(lab) if "r03" in u["chaptersRead"]]
    assert len(who)==1
    return who[0]


def supply(lab,q,w):
    travel(lab,q.name,(-37,75,-17))
    for material,count,label in (("torch",8,"火把"),("torch",8,"火把"),("bread",6,"面包")):
        yard.send(lab,f"give {q.name} minecraft:{material} {count}","Gave")
        board=use(w,(-36,75,-18),"公会交易板")
        press(w,board,label+"×"+str(count))
        press(w,w.page("当面核对"),"确认交付")
        w.page("交易回执")
    c=town(lab)
    assert c["progress"]==c["need"]
    print("PASS other visitor finished the public project through three actual public handovers",flush=True)


def book(lab,p,v,word):
    stand(lab,p,v,"r03")
    line=ask(v,"雨笺","我想翻翻上次的信","旧信夹")
    assert "少一拍的船谣" in str(line) and "斜着压" in str(line) and word in str(line),str(line["body"])[:530]
    return line


def readers(lab,p,v,finish):
    status=town(lab)
    assert status["situation"]=="lantern" and status["progress"]<status["need"],status["progress"]
    before=writer(lab)
    assert [x["number"] for x in before["letters"]["r03"]]==[2,1]
    q,w=t.enter(lab,"QdOther",2)
    artificial(lab,q.name)
    go(lab,q,"r03")
    page=book(lab,p,v,"还在办")
    press(v,page,"第1回")
    back=v.page("旧信夹")
    assert "追查旧账" in str(back) and "那我不追债了" in str(back)
    press(v,back,"全部旧信")
    index=v.page("旧信夹")
    press(v,index,"雨笺")
    latest=v.page("旧信夹")
    assert "斜着压" in str(latest)
    press(v,back,"全部旧信")
    time.sleep(.5)
    assert v.pages.empty() and w.pages.empty()
    go(lab,q,"r03")
    other=ask(w,"雨笺","想看看以前的信","旧信夹")
    assert "交回第一封" in str(other) and "少一拍的船谣" not in str(other) and "追查旧账" not in str(other)
    assert writer(lab)==before
    print("PASS private notebook, reader, first page, return, old click and empty second account",flush=True)
    if finish:
        supply(lab,q,w)
        book(lab,p,v,"等晨钟验收")
        assert writer(lab)==before
    depart(lab,q,1)


def main():
    finish="--finish" in sys.argv
    legacy="--legacy" in sys.argv
    if finish:sys.argv.remove("--finish")
    if legacy:sys.argv.remove("--legacy")
    assert not finish or not legacy
    args=yard.base.options()
    lab,_=opening(args)
    assert lab.home.resolve().parent==args.cache and lab.home.name.startswith("qd-")
    jar=lab.home/"plugins/qideng-guild.jar"
    current=jar.read_bytes()
    if legacy:
        with ZipFile(ROOT/"cloud/release/qideng-paper-26.3-qd18b.zip") as z:
            old=z.read("plugins/qideng-guild.jar")
        assert hashlib.sha256(old).hexdigest()=="a192731024823cc83823204912625241ff27884fbd793c5fd9379a92aff973c7"
        jar.write_bytes(old)
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            start(lab,p,v)
            session(lab,p,v,1)
            if not legacy:readers(lab,p,v,finish)
            depart(lab,p,0)
        prior=writer(lab)
        if legacy:jar.write_bytes(current)
        for i in range(1 if finish or legacy else 4):overnight(lab,args)
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab,again=True)
            c=town(lab)
            if legacy:
                assert "letters" not in prior and not writer(lab).get("letters")
                assert c["season"]==1
                word="旧卷没有记下"
            else:
                assert c["season"]==2 and c["issues"][0]["done"]==finish
                word="办成了" if finish else "当期没办完"
                reading=book(lab,p,v,word)
                press(v,reading,"读下一封")
                assert word in str(v.page("选一条路")) and not writer(lab)["active"]
                assert writer(lab)["letters"]==prior["letters"]
            stand(lab,p,v,"r03")
            options=ask(v,"雨笺","《少一拍的船谣》后来呢？","选一条路")
            assert "第3回" in str(options) and word in str(options) and "至少带" in str(options)
            press(v,options,"探路" if finish else "验看书架")
            v.page("往来书")
            tasks=writer(lab)["active"]["r03"]["steps"]
            if finish:
                assert tasks[0]["type"]=="talk" and tasks[0]["target"]=="s01"
                assert tasks[1]["type"]=="talk" and "渡口点起夜灯" in tasks[1]["line"]
                assert any(s["type"]=="gate" for s in tasks)
            else:
                assert (tasks[0]["type"],tasks[0]["target"],tasks[0]["name"])==("give","s01","PAPER")
                if legacy:assert "结项单" in tasks[1]["line"]
                else:assert (tasks[1]["type"],tasks[1]["target"],tasks[1]["name"])==("give","r02","TORCH")
            print("PASS signed third path",word,[(k["type"],k["target"],k["name"]) for k in tasks[:3]],flush=True)
            depart(lab,p,0)
        frozen=writer(lab)["active"]["r03"]
        for i in range(4):overnight(lab,args)
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab,again=True)
            assert writer(lab)["active"]["r03"]==frozen
            assert town(lab)["season"]>frozen["season"]
            if not finish:
                give(lab,"paper",1)
                before=amount(lab,"paper")
            stand(lab,p,v,"s01")
            page=ask(v,"柳墨","我回来了","往来书")
            label="听柳墨说" if finish else "确认交给"
            press(v,page,label)
            v.page("往来书")
            press(v,page,label)
            time.sleep(.5)
            assert v.pages.empty() and writer(lab)["active"]["r03"]["position"]==1
            if not finish:assert amount(lab,"paper")==before-1
            if not finish and not legacy:
                give(lab,"torch",1)
                oldstock=town(lab)["stocks"].get("TORCH",0)
                stand(lab,p,v,"r02")
                page=ask(v,"闻潮","我回来了","往来书")
                press(v,page,"确认交给")
                v.page("往来书")
                assert town(lab)["stocks"]["TORCH"]==oldstock+1 and writer(lab)["active"]["r03"]["position"]==2
                assert any(not i["done"] and i["number"]==1 for i in town(lab)["issues"])
                print("PASS deferred project received one torch without rewriting its issue",flush=True)
            depart(lab,p,0)
        print("PASS relog, new issue, signed route intact, first witness exactly once",flush=True)
        t.clean(lab)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":main()
