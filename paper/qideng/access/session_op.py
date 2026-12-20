"""Disposable protocol 777 session OP test. Only the synthetic QdCity binding is ever used."""
from pathlib import Path
import json, shutil, sqlite3, sys, time
from peer import Peer, prepare, assert_clean
from lab import Lab, options
import accounts
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"commons"))
import install

def main():
    args=options()
    lab=Lab(args)
    prepare(lab)
    accounts.provision(lab.home,accounts.artifacts(args.cache))
    path,pin=install.ARTIFACTS[0]
    lp=install.fetch(args.cache/Path(path).name,"https://cdn.modrinth.com/data/"+path,pin)
    shutil.copy(lp,lab.home/"plugins")
    cfg=lab.home/"plugins/LuckPerms"
    cfg.mkdir()
    (cfg/"config.yml").write_text(install.CONFIG["LuckPerms"],"ascii")
    for source,dest in (("auth-libraries","libraries"),("commons-libraries","libraries"),("commons-lp","plugins/LuckPerms/libs")):
        if (args.cache/source).is_dir():
            shutil.copytree(args.cache/source,lab.home/dest,dirs_exist_ok=True)
    home=lab.home
    op=home/"plugins/QidengAccess/operator.txt"
    op.parent.mkdir(exist_ok=True)
    def ops():
        return json.loads((home/"ops.json").read_text("utf8"))
    def empty():
        for i in range(30):
            time.sleep(.2)
            if not ops() and not op.with_suffix(".active").exists():return
        raise AssertionError("operator not cleared")
    def start():
        p=Peer(lab,"QdCity").start()
        p.wait("首次 /register")
        empty()
        return p
    def success():
        p=start()
        p.login()
        p.wait("验证通过",20)
        p.wait("本次登录已获得 OP",12)
        row,=ops()
        assert row["uuid"]==str(p.uuid) and row["name"]=="QdCity" and row["level"]==4 and not row["bypassesPlayerLimit"],row
        print("PASS authenticated, exactly one level 4 OP",flush=True)
        return p
    try:
        with lab.run():
            p=start()
            p.register()
            p.wait("验证通过",20)
            empty()
            with sqlite3.connect((home/"plugins/AuthMe/authme.db").as_uri()+"?mode=ro",uri=True) as db:
                registered=db.execute("SELECT regdate FROM authme WHERE username='qdcity'").fetchone()[0]
            line=f"QdCity {p.uuid} "
            p.close()
            time.sleep(1)
            op.write_text(line+str(registered-1),"ascii")
            p=start()
            p.login()
            p.wait("验证通过",20)
            time.sleep(1)
            empty()
            print("PASS previous registration cannot inherit OP",flush=True)
            p.close()
            time.sleep(1)
            op.write_text(line+str(registered),"ascii")
            p=start()
            p.login(mismatch=True)
            p.wait_kick("错误的密码",20)
            empty()
            print("PASS wrong password, zero OP",flush=True)
            time.sleep(1)
            p=success()
            time.sleep(1.1)
            p.command("minecraft:gamemode creative")
            time.sleep(.7)
            lab.send("execute if entity @a[name=QdCity,gamemode=creative] run say QD_OP_CREATIVE")
            lab.wait("QD_OP_CREATIVE",6)
            other=Peer(lab,"QdOther").start()
            other.wait("首次 /register")
            other.register()
            other.wait("验证通过",20)
            assert [n["name"] for n in ops()]==["QdCity"]
            other.close()
            print("PASS native creative and other account stayed ordinary",flush=True)
            p.command("logout")
            p.wait_kick("",15)
            empty()
            print("PASS logout revoked OP",flush=True)
            time.sleep(1)
            p=success()
            p.close()
            empty()
            print("PASS reconnect and quit cleanup",flush=True)
            time.sleep(1)
            p=success()
        empty()
        print("PASS shutdown cleanup",flush=True)
    finally:
        assert_clean(lab)

if __name__=="__main__":
    main()
