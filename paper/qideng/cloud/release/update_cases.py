"""Exercise the real Windows preflight on a new temporary instance, without starting or contacting a server."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile
from check_update import digest, verify, FILES, PLUGINS

REL=Path(__file__).resolve().parent
ROOT=REL.parents[1]
sys.path.insert(0,str(ROOT))
from access import accounts
import build
from cloud.release.bundle import NAME, verify_delta

def refused(package,instance,why):
    try:
        verify(package,instance)
    except ValueError as error:
        assert why in str(error),str(error)
    else:raise AssertionError("expected "+why)

def preflight(root,expected=None):
    result=subprocess.run(["pwsh","-NoProfile","-NonInteractive","-Command",
                           ". ./ops/Instance.ps1; Assert-QidengSettings"],
                          cwd=root,capture_output=True,timeout=20)
    if expected is None:
        assert result.returncode==0,result.stderr[:600]
    else:
        assert result.returncode!=0 and expected.encode("ascii") in result.stderr,result.stderr[:600]

def exercise(cache,temp):
    package=temp/"package"
    root=temp/"fixture"
    server=root/"server"
    ops=root/"ops"
    package.mkdir()
    ops.mkdir(parents=True)
    (server/"plugins/voicechat").mkdir(parents=True)
    (root/"jdk/bin").mkdir(parents=True)
    (root/"qideng.instance").write_text("qideng-paper-26.3","ascii")
    with zipfile.ZipFile(REL/NAME) as z:
        assert set(z.namelist())==FILES|{"SHA256SUMS"}
        for n in FILES|{"SHA256SUMS"}:
            file=package/n
            file.parent.mkdir(exist_ok=True)
            file.write_bytes(z.read(n))
    assert verify(package)=="2ff3dba565cfaa63857c0ccdf4b64ee0feff89fd273b52b05a4acb8c354ea42c"
    verify_delta({name:(package/name).read_bytes() for name in PLUGINS|{"access.sha256"}})
    print("PASS qd30 to qd31 replaces only Access and its matching pin",flush=True)
    assert (package/"check_update.py").read_bytes()==(REL/"check_update.py").read_text("utf8").encode()
    subprocess.run([sys.executable,"-I","-B","-S",package/"check_update.py"],check=True)
    previous=REL/"qideng-paper-26.3-qd21.zip"
    last=REL/"qideng-paper-26.3-qd21a.zip"
    assert digest(last)=="0b35845cd8e44a196cf56359aae064a5a5b42afa8cf0968de693ebcee2d0732b"
    changed={"plugins/qideng-"+name+".jar" for name in
             ("access","agents","cloud","commons","guild","residents","skyvoice","society","voice","wardrobe")}
    assert digest(previous)=="480fa8f89eecdd3551cd6aeb2dd763cce48a7d55ba3a8907bfa24a51b5a5e804"
    with zipfile.ZipFile(previous) as z, zipfile.ZipFile(last) as recent:
        for n in PLUGINS:assert z.read(n)==recent.read(n)
        assert {n for n in PLUGINS if recent.read(n)!=(package/n).read_bytes()}==changed
        assert recent.read("access.sha256")!=(package/"access.sha256").read_bytes()
    print("PASS exact ten-plugin update from qd21 and qd21a including the new login pin",flush=True)
    old=REL/"qideng-paper-26.3-qd20a.zip"
    assert digest(old)=="31e3d55cd89a7908476af60fc8dc3d216866ea0a3ce4b26e277be770a65aa68b"
    with zipfile.ZipFile(old) as z:
        access=temp/"qideng-access.jar"
        access.write_bytes(z.read("plugins/qideng-access.jar"))
        for n in PLUGINS-{"plugins/qideng-access.jar"}:
            (server/n).write_bytes(z.read(n))
    for f in (ROOT/"access/ops/Offline.ps1",ROOT/"frontier/ops/Instance.ps1"):
        shutil.copyfile(f,ops/f.name)
    assert digest(cache/"paper-26.3-277.jar")==build.PAPER
    shutil.copyfile(cache/"paper-26.3-277.jar",server/"paper.jar")
    shutil.copyfile(Path(os.environ["JAVA_HOME"])/"bin/java.exe",root/"jdk/bin/java.exe")
    (server/"plugins/voicechat/voicechat-server.properties").write_text("port=24633\n","ascii")
    (server/"server.properties").write_text(
        "server-ip=\nserver-port=25633\nonline-mode=false\nenforce-secure-profile=false\nwhite-list=true\n"
        "enforce-whitelist=false\nenable-rcon=false\nenable-query=false\nmanagement-server-enabled=false\n","ascii")
    (server/"spigot.yml").write_text("commands:\n  log: false\n","ascii")
    accounts.provision(server,(cache/accounts.AUTH,cache/accounts.PACKETS,access))
    preflight(root)
    refused(package,root,"installed jar differs")
    replaced=[]
    for n in PLUGINS:
        if digest(package/n)!=digest(server/n):
            shutil.copyfile(package/n,server/n)
            replaced.append(n)
    assert set(replaced)==changed|{"plugins/qideng-"+m+".jar" for m in ("access","frontier")}
    pin=server/"access.sha256"
    saved=pin.read_bytes()
    preflight(root,"Offline plugin integrity check failed: Access")
    refused(package,root,"stale server/access.sha256")
    assert saved==pin.read_bytes()
    print("PASS old preflight, stale digest independently refused by checker and Windows supervisor",flush=True)
    shutil.copyfile(package/"access.sha256",pin)
    def fingerprint():return {p:digest(p) for p in root.rglob("*") if p.is_file()}
    before=fingerprint()
    preflight(root)
    verify(package,root)
    subprocess.run([sys.executable,"-I","-B","-S",package/"check_update.py","--instance",root],check=True)
    assert before==fingerprint()
    print("PASS 14 qd31 jars, matched digest, real Windows startup check, no instance edits",flush=True)
    pin.write_bytes(pin.read_bytes().strip()+b"\r\n")
    preflight(root)
    verify(package,root)
    pin.write_bytes(saved+saved)
    refused(package,root,"invalid access.sha256 format")
    preflight(root,"Invalid access.sha256")
    shutil.copyfile(package/"access.sha256",pin)
    p=package/"SHA256SUMS"
    with p.open("ab") as f:f.write(b"0"*64+b"  ../fixture/server/access.sha256\n")
    refused(package,root,"unexpected manifest entry")
    print("PASS CRLF, malformed digest and out-of-scope manifest case",flush=True)

if __name__=="__main__":
    if os.name!="nt" or not __debug__:raise SystemExit("Windows PowerShell 7.2+, normal Python assertions required")
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache",type=Path,required=True)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="pin-qd31-") as tmp:exercise(args.cache.resolve(strict=True),Path(tmp).resolve())
