"""Upgrade a fresh, synthetic qd6 diary without copying a live world or importing any accounts."""
import hashlib
from pathlib import Path
import re
import sqlite3
import sys
import time
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as t
from village import cmd, stats, yard


def go(lab,again):
    p,ui=t.enter(lab,again=again)
    lab.send("weather clear")
    lab.send("time set 1000")
    t._move(lab,"0.5 71 9.5")
    t._settled(lab,0,again)
    return p,ui


def tell(lab,p,role,question,want=None):
    time.sleep(1.7)
    tag="@e[tag=qd_resident_"+role+",limit=1]"
    yard.send(lab,"execute at "+tag+" run tp QdCity ~ ~ ~0.8","Teleported QdCity",20)
    was=stats(lab)
    cmd(p,"talk "+role+" "+question)
    if want:
        p.wait(re.compile(r"(?s)(?=.*木槿)(?=.*"+want+")"),15)
    return t.until(lab,lambda x:x["private"]==was["private"]+1,"one accepted question",13)


def rows(lab):
    url=(lab.home/"plugins/QidengSociety/diary.sqlite").resolve().as_uri()+"?mode=ro"
    with sqlite3.connect(url,uri=True) as db:
        assert db.execute("PRAGMA integrity_check").fetchone()[0]=="ok"
        return dict(db.execute("SELECT actor,interest FROM bonds WHERE peer LIKE 'p:%'"))


def main():
    source=t.ROOT/"cloud/release/qideng-paper-26.3-qd6.zip"
    assert hashlib.sha256(source.read_bytes()).hexdigest()=="6c2c059edcf1900cfe6c30844d1832325d7b20b78bc5182d800ec628acde3b06"
    lab,udp=t.prepare(yard.base.options(),t.LOCAL)
    new={}
    with zipfile.ZipFile(source) as package:
        for name in package.namelist():
            if name.startswith("plugins/"):
                path=lab.home/name
                new[path]=path.read_bytes()
                path.write_bytes(package.read(name))
    try:
        with lab.run():
            p,ui=go(lab,False)
            tell(lab,p,"r01","我喜欢蓝色")
            tell(lab,p,"r02","我喜欢红色")
            yard.detach(lab,p)
        assert rows(lab)=={"r01":"蓝色","r02":"红色"}
        print("PASS two private memories written by released qd6",flush=True)
        for path,data in new.items():
            path.write_bytes(data)
        with lab.run():
            p,ui=go(lab,True)
            cmd(p,"memory r01","对方喜欢蓝色")
            cmd(p,"memory r02","对方喜欢红色")
            tell(lab,p,"r01","我爱吃面包，也喜欢苹果")
            cmd(p,"memory r01","对方喜欢蓝色、面包、苹果")
            tell(lab,p,"r01","还记得我喜欢什么颜色吗","蓝色")
            tell(lab,p,"r01","你记得我爱吃什么吗","面包")
            tell(lab,p,"r01","我不喜欢红色")
            cmd(p,"memory r01","对方喜欢蓝色、面包、苹果")
            tell(lab,p,"r01","我现在喜欢绿色")
            changed=tell(lab,p,"r01","我喜欢什么颜色","绿色")
            if t.LOCAL:
                assert changed["local"]>=4
            cmd(p,"memory r01","对方喜欢绿色、面包、苹果")
            cmd(p,"forget 未登记的角色","请指定一位居民")
            cmd(p,"forget 闻潮")
            dialog=ui.page("清除居民记忆")
            assert "闻潮" in str(dialog["body"])
            ui.choose(dialog,"保留记录")
            cmd(p,"memory r02","对方喜欢红色")
            cmd(p,"forget 闻潮")
            ui.choose(ui.page("清除居民记忆"),"确认清除")
            p.wait("已清除闻潮对你的交往记录")
            cmd(p,"memory r02","还没有交往记录")
            cmd(p,"memory r01","对方喜欢绿色、面包、苹果")
            print("PASS qd6 records kept, correct category, negation, update, cancel and selective erasure",flush=True)
            yard.detach(lab,p)
        assert rows(lab)=={"r01":"绿色、面包、苹果"}
        with lab.run():
            p,ui=go(lab,True)
            cmd(p,"memory r01","对方喜欢绿色、面包、苹果")
            cmd(p,"memory r02","还没有交往记录")
            tell(lab,p,"r01","你记得我喜欢什么颜色吗","绿色")
            cmd(p,"forget")
            ui.choose(ui.page("清除居民记忆"),"确认清除")
            p.wait("已清除居民对你的交往记录")
            yard.detach(lab,p)
        assert not rows(lab)
        t.clean(lab)
        print("PASS durable selective erasure and full deletion across three starts",flush=True)
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    main()
