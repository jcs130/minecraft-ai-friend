"""One anonymous acceptance run against the public site. No logins, redirects or work contents."""
from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import sys
import time
from pathlib import Path

HOME=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(HOME))
from package import parts

HOST="mc.kangqiang.site"
API="/api/v1/qideng/"


def require(ok,what):
    if not ok:
        raise ValueError(what)


def read(c,path,limit=500_000):
    c.request("GET",path,headers={"Accept-Encoding":"identity"})
    r=c.getresponse()
    require(r.status==200,f"{path} returned {r.status}")
    if path.endswith((".mrpack",".jar")):
        require(r.getheader("Content-Disposition")=='attachment; filename="'+path.split('/')[-1]+'"',"download filename")
        require(r.getheader("Content-Type")=="application/octet-stream","download type")
    if path.startswith(API):
        require("no-store" in r.getheader("Cache-Control",""),f"unexpected cache policy for {path}")
        require("application/json" in r.getheader("Content-Type",""),"expected public JSON")
    data=r.read(limit+1)
    require(len(data)<=limit,"oversized response")
    return data


def board(c):
    x=json.loads(read(c,API+"world"))
    require(set(x)==set("edition sampledAt online capacity weather ticks council residents orders routes waterfront".split()),
            "unexpected city fields")
    require(x["edition"]==1 and 0<=x["online"]<=x["capacity"] and x["capacity"]>0,"unexpected status")
    require(len(x["residents"])==len({r["portrait"] for r in x["residents"]})==40,"incomplete residents")
    require(len(x["routes"])==16 and sum(len(r["rooms"]) for r in x["routes"])==58,"incomplete guide")
    w=x["waterfront"]
    require(len(w["lots"])==5 and 0<=w["built"]<=5 and w["hunt"]["round"]>=1,"unavailable city projects")
    print("PASS public town",x["online"],"/",x["capacity"],"40 residents,",len(x["orders"]),
          "orders, 58 rooms, phase",w["built"],"tide",w["hunt"]["round"],flush=True)
    return int(x["sampledAt"])


def check(images):
    c=http.client.HTTPSConnection(HOST,timeout=16)
    try:
        first=board(c)
        started=time.monotonic()
        for name in ("gallery","library"):
            page=json.loads(read(c,API+name+"/1"))
            require(set(page)=={"items","total","pages","page"} and page["page"]==1,"invalid first shelf")
            require(0<=len(page["items"])==min(12,page["total"]) and
                    all(set(a)=={"key","kind","title","by","published"} for a in page["items"]),"unexpected metadata")
            print("PASS public count",name,page["total"],flush=True)
        for path in ("/","/index.html"):
            require(read(c,path)==(HOME/"public/home.html").read_bytes().replace(b"\r\n",b"\n"),"home edition")
        station=read(c,"/station")
        require(station.count(b'src="/qideng/station.mjs"')==1,"legacy return link")
        for path in ("/api/v1/session","/api/v1/site"):
            require(isinstance(json.loads(read(c,path)),dict),"account service unavailable")
        require(b"<html" in read(c,"/downloads.html").lower(),"downloads")
        require(b"<html" in read(c,"/map.html").lower(),"map")
        print("PASS root, index, original account entry, site, session, downloads and map",flush=True)
        total=0
        for name,expected in parts():
            if name.startswith("society/portraits/"):
                path="/qideng/people/"+Path(name).name
            elif name.startswith("reports/"):
                path="/qideng/guide/"+Path(name).name
            elif name.startswith("portal/public/") and not name.endswith(".html"):
                path="/qideng/"+Path(name).name
            else:
                continue
            if path.endswith(".png") and not images:
                continue
            actual=read(c,path,max(len(expected),2_000_000))
            require(hashlib.sha256(actual).digest()==hashlib.sha256(expected).digest(),path+" edition")
            total+=1
        require(total==(54 if images else 7),"unexpected number of public files")
        print("PASS identical static files",total,flush=True)
        # The public publisher sends a fresh sample about every nine seconds.
        # Verify actual movement with a second connection, independent of the tester's clock.
        time.sleep(max(0,12-(time.monotonic()-started)))
    finally:
        c.close()
    c=http.client.HTTPSConnection(HOST,timeout=16)
    try:
        require(board(c)>first,"no new live sample")
    finally:
        c.close()
    print("PASS fresh publisher sample",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images",action="store_true",help="also verify 40 portraits, three public buildings and four guide screenshots")
    check(parser.parse_args().images)
