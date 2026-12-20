"""Disposable two-reader photography, opt-in, diaries, publication and take-down."""
import time,uuid,hashlib,json,sqlite3
from keepsake_it import yard

def identity(name):
    return str(uuid.UUID(bytes=hashlib.md5(("OfflinePlayer:"+name).encode()).digest(),version=3))

def place(lab):
    # A synthetic letterpress proof, never an actual user's picture.
    from PIL import Image,ImageDraw
    folder=lab.home/"plugins/QidengGuild/inbox"
    folder.mkdir()
    sample=Image.new("RGB",(400,256),"#182539")
    d=ImageDraw.Draw(sample)
    d.ellipse((138,59,274,195),fill="#ebbaa3")
    d.polygon([(38,200),(186,151),(278,205),(405,145),(404,260),(38,260)],fill="#416360")
    sample.save(folder/(identity("QdCity")+".png"))

def test(lab,send,until):
    def check(*states):
        if hasattr(lab,"window"):
            for word in states:
                until("WEB "+word)
                lab.window.check(word)
                send("OK")
    for player,x in (("QdCity",-40.43),("QdOther",-39.16)):
        yard.send(lab,f"tp {player} {x} 73 2.5 180 -12","Teleported")
    send("LENS")
    check("private")
    until("POSE")
    for player,x in (("QdCity",-40.43),("QdOther",-39.16)):
        yard.send(lab,f"tp {player} {x} 73 2.5 0 0","Teleported")
    send("READY")
    check("pending","joint","revoked")
    until("GROUP")
    yard.send(lab,"tp QdCity -42.5 75 -15 90 8","Teleported")
    yard.send(lab,"tp QdOther -43.5 75 -13.5 90 8","Teleported")
    send("ALBUM")
    until("WALL")
    check("in-game","illustrated","recall","reshow","clean")
    until("PASS")
    time.sleep(1.5)
    yard.send(lab,"list","There are 0 of a max")

def verify(lab):
    folder=lab.home/"plugins/QidengGuild"
    assert not (folder/"hall.qmh").exists() and not (folder/"custodian.seal").exists()
    assert len(set(json.loads((folder/"viewer.installed").read_bytes())["maps"]+
                   json.loads((folder/"heritage.installed").read_bytes())["maps"]))==20
    with sqlite3.connect((folder/"albums.sqlite").as_uri()+"?mode=ro",uri=True) as c:
        assert c.execute("PRAGMA quick_check").fetchall()==[("ok",)]
        assert c.execute("SELECT count(*) FROM works WHERE offered!=0 OR shown!=0 OR share IS NOT NULL").fetchone()==(0,)
        assert dict(c.execute("SELECT kind,count(*) FROM works GROUP BY kind"))==dict(PHOTO=1,BOOK=1,NOTE=1,ART=1)
        assert c.execute("SELECT count(*) FROM bindings").fetchone()==(1,)
        assert c.execute("SELECT count(*) FROM plates").fetchone()==(2,)
        assert c.execute("SELECT count(*) FROM collected").fetchone()==(1,)
        for i,(data,) in enumerate(c.execute("SELECT png FROM plates ORDER BY id")):
            assert data.startswith(bytes.fromhex("89504e470d0a1a0a"))
            if i==0:(lab.home/"lens-proof.png").write_bytes(data)
    print("PASS real shutter / no public contents after recall / approved art / illustrated diary / separate readers",flush=True)
