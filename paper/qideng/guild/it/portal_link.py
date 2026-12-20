"""No public installation, fixtures and keys for this test are scoped to one isolated lab."""
import http.client,json,os,subprocess,time,sys
from pathlib import Path
from contextlib import ExitStack
from mine import run,via
from studio import place,verify,identity
from keepsake_it import fixture,loaded,t,yard

ROOT=Path(__file__).resolve().parents[2]/"portal"

class Site:
    def __init__(self,home,pages):
        self.home=home
        self.process=subprocess.Popen(["node",str(ROOT/"tests/lab.mjs"),str(home)]+(["--pages"] if pages else []),
              stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding="utf8",
              creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        line=self.process.stdout.readline()
        assert line.startswith("PORTAL LAB "),line
        self.port=int(line.split()[-1])
        self.readers=ExitStack()
        self.retired=[]
        self.active=[]
        print("READING ROOM",self.port,flush=True)

    def get(self,route,status=200,method="GET"):
        c=http.client.HTTPConnection("127.0.0.1",self.port,timeout=12)
        try:
            c.request(method,"/api/v1/qideng/"+route)
            r=c.getresponse()
            raw=r.read()
            assert r.status==status,(route,r.status,status)
            assert "no-store" in r.getheader("Cache-Control")
            if status!=200:return
            if route.startswith(("image/","thumb/")):
                assert r.getheader("Content-Type")=="image/png" and raw[:8]==bytes.fromhex("89504e470d0a1a0a")
                assert int.from_bytes(raw[16:20],"big")==int.from_bytes(raw[20:24],"big")==(768 if route.startswith("image/") else 256)
                return raw
            text=raw.decode()
            assert all(x not in text for x in ("QdOther","晴天开卷","借一把竹伞","带来的画",identity("QdCity"),identity("QdOther"),'"guest"','"author"','"owner"'))
            return json.loads(text)
        finally:c.close()

    def ready(self):
        end=time.monotonic()+20
        while True:
            try:
                state=self.get("world")
                break
            except AssertionError:
                if time.monotonic()>=end:raise
                time.sleep(.35)
        limit=int(next(x.split("=")[1] for x in (self.home/"server.properties").read_text("utf8").splitlines() if x.startswith("max-players=")))
        assert len(state["residents"])==40 and len(state["routes"])==16 and state["capacity"]==limit
        assert len(set(x["portrait"] for x in state["residents"]))==40
        (self.home/"public-board.json").write_text(json.dumps(state,ensure_ascii=False),encoding="utf8")
        assert len(state["waterfront"]["lots"])==5 and state["waterfront"]["built"]==0
        assert state["waterfront"]["hunt"]["round"]==1 and len(state["orders"])>=40
        assert sum(len(x["rooms"]) for x in state["routes"])==58
        assert "QdCity" not in json.dumps(state)
        print("PASS anonymous board",len(state["orders"]),"orders,",len(state["residents"]),"residents, 58 rooms",flush=True)
        for bad in ["gallery/0","work/1","image/1","gallery/1?owner=QdCity","photo/me","library/10000","account","../albums.sqlite"]:
            self.get(bad,404)
        self.get("gallery/1",405,"POST")

    def check(self,state):
        pictures=self.get("gallery/1")
        books=self.get("library/1")
        assert len(pictures["items"])==pictures["total"]==int(state in ("joint","illustrated","reshow"))
        assert len(books["items"])==books["total"]==int(state=="illustrated")
        if pictures["total"]:
            p=pictures["items"][0]
            assert p["by"]=="QdCity" and p["kind"]=="PHOTO"
            key=p["key"]
            assert key not in self.retired and len(key)==36
            assert self.get("work/"+key)["work"]==p
            assert self.get("image/"+key) and self.get("thumb/"+key)
            self.active=[key]
            if state=="illustrated":
                item=books["items"][0]
                volume=self.get("work/"+item["key"])
                assert item["title"]=="风在山中"
                assert "封存-春天" in volume["pages"][0]["text"] and volume["pages"][0]["image"]==key
                self.get("image/"+item["key"],404)
                self.active.append(item["key"])
                if hasattr(self,"browser"):
                    self.browser(self.port,state)
                    self.recalled=self.readers.enter_context(self.witness(self.port))
        if state=="recall" and hasattr(self,"browser"):
            self.recalled()
            self.readers.close()
        if state in ("revoked","recall","clean"):
            self.retired+=self.active
            self.active=[]
        for link in self.retired:
            self.get("image/"+link,404)
            self.get("thumb/"+link,404)
            self.get("work/"+link,404)
        print("PASS PUBLIC",state,"photos",pictures["total"],"books",books["total"],"retired",len(self.retired),flush=True)
    def close(self):
        self.readers.close()
        self.process.stdin.close()
        try:self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:self.process.terminate();self.process.wait(timeout=5)
        self.process.stdout.close()

def main():
    pages="--pages" in sys.argv
    legacy="--via" in sys.argv
    for key in ("--pages","--via"):
        if key in sys.argv:sys.argv.remove(key)
    os.environ["QIDENG_TEST_TIDELINE"]="1"
    lab,udp=fixture(yard.base.options())
    if legacy:via(lab)
    place(lab)
    lab.window=site=Site(lab.home,pages)
    try:
        if pages:
            sys.path.insert(0,str(ROOT/"tests"))
            from browser import review,witness_recall
            site.browser=review
            site.witness=witness_recall
        site.get("world",503)
        with lab.run():
            loaded(lab)
            site.ready()
            run(lab,"26.1" if legacy else "26.3","site")
        time.sleep(.6)
        site.get("world",503)
        site.get("gallery/1",503)
        verify(lab)
        with lab.run():
            loaded(lab)
            site.ready()
            site.check("clean")
        verify(lab)
        t.clean(lab)
    finally:
        site.close()
        yard.base.assert_clean(lab)

if __name__=="__main__":main()
