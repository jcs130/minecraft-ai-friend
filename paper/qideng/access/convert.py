"""One-way enrollment of an EMPTY, stopped Qideng host. No player UUID migration."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import time

from accounts import artifacts, provision
from build import ROOT, build, fetch
from voice import replay as voice


def check(root):
    if root.resolve(strict=True)!=root or (root/"qideng.instance").read_text("utf-8-sig").strip()!="qideng-paper-26.3":
        raise ValueError("dedicated Qideng instance required")
    server=root/"server"
    for p in (server,server/"plugins",root/"ops",root/"run",root/"rollbacks",server/"qideng"):
        if p.resolve()!=p:
            raise ValueError("linked instance paths not supported")
    if (server/"plugins/AuthMe").exists() or (root/"ops/Offline.ps1").exists():
        raise ValueError("already has local-account configuration")
    state=root/"run/watch.json"
    if state.exists() and json.loads(state.read_text("utf-8"))["Phase"]!="Stopped":
        raise ValueError("stop the instance before enrolling")
    for name in ("ops.json","whitelist.json","usercache.json"):
        path=server/name
        if path.exists() and json.loads(path.read_text("utf-8"))!=[]:
            raise ValueError("not an empty instance, review identity migration first")
    if any(p.is_file() for name in ("players","playerdata","stats","advancements")
           for p in (server/"qideng"/name).rglob("*")):
        raise ValueError("player data present, refuse UUID change")
    props=(server/"server.properties").read_text("utf-8")
    for entry in ("level-name=qideng","server-port=25633","online-mode=true","enforce-secure-profile=true",
                  "white-list=false","enforce-whitelist=false","enable-rcon=false","enable-query=false"):
        if props.splitlines().count(entry)!=1:
            raise ValueError("unexpected source instance")
    return props


def deploy(root,cache):
    check(root)
    os.environ["JAVA_HOME"]=str(root/"jdk")
    for key in ("JAVA_TOOL_OPTIONS","_JAVA_OPTIONS","JDK_JAVA_OPTIONS"):
        os.environ.pop(key,None)
    jars=artifacts(cache)
    residents=build("residents",cache)
    svc=fetch(cache/voice.SVC_NAME, voice.SVC_URL, voice.SVC_SHA)
    city=[residents,build("core",cache),build("frontier",cache),build("growth",cache),
          build("voice",cache,[residents,svc])]
    server=root/"server"
    spigot=server/"spigot.yml"
    text=spigot.read_text("utf-8") if spigot.exists() else "commands:\n  log: true\n"
    if not re.search(r"(?m)^commands:\s*\n(?:  [^\n]*\n)*?  log: true$",text) or text.splitlines().count("  log: true")!=1:
        raise ValueError("review spigot command log setting")
    props=check(root)
    # Never overwrite a prior snapshot. The on-disk profile stays online until the last rename.
    backup=root/"rollbacks"/("before-accounts-"+time.strftime("%Y%m%d-%H%M%S"))
    backup.mkdir(parents=True,exist_ok=False)
    shutil.copytree(root/"ops",backup/"ops")
    for p in [server/"server.properties",spigot,*[server/"plugins"/jar.name for jar in city]]:
        if p.exists():
            dst=backup/p.relative_to(root)
            dst.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(p,dst)
    for script in ("Watch.ps1","Instance.ps1"):
        shutil.copyfile(ROOT/"frontier/ops"/script,root/"ops"/script)
    shutil.copyfile(ROOT/"access/ops/Offline.ps1",root/"ops/Offline.ps1")
    provision(server,jars)
    for jar in city:
        shutil.copyfile(jar,server/"plugins"/jar.name)
    spigot.write_text(text.replace("  log: true\n","  log: false\n"),"utf-8")
    props=re.sub(r"(?m)^(online-mode|enforce-secure-profile)=true$",r"\1=false",props)
    props=re.sub(r"(?m)^white-list=false$","white-list=true",props)
    temp=server/"server.properties.local-new"
    with temp.open("x",encoding="utf-8") as out:
        out.write(props)
    temp.replace(server/"server.properties")
    print("Local account policy staged, server stopped, snapshot",backup.name)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--instance",type=Path,required=True)
    parser.add_argument("--cache",type=Path,default=ROOT/".lab")
    parser.add_argument("--empty-local-accounts",action="store_true",required=True)
    args=parser.parse_args()
    deploy(args.instance.absolute(),args.cache.resolve())
