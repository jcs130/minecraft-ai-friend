"""Read-only verification of an extracted Qideng update, optionally against an existing offline instance."""
import argparse
import hashlib
from pathlib import Path
import re
import stat
import sys

HERE=Path(__file__).resolve().parent
MODULES="access agents cloud commons core frontier growth guild residents skyvoice society voice wardrobe workshop".split()
PLUGINS={f"plugins/qideng-{m}.jar" for m in MODULES}
FILES=PLUGINS|{"README.md","LICENSE","access.sha256","check_update.py"}

def check(value,message):
    if not value:
        raise ValueError(message)

def regular(root,name):
    path=root/name
    check(root.is_absolute() and path.resolve()==path and root.resolve()==root,"unexpected link or path")
    for p in (path,*path.parents):
        info=p.lstat()
        check(not p.is_symlink() and not getattr(info,"st_file_attributes",0)&stat.FILE_ATTRIBUTE_REPARSE_POINT,
              f"linked path refused for {name}")
        if p==root:break
    check(stat.S_ISREG(path.lstat().st_mode),f"not a regular file: {name}")
    return path

def digest(path):
    with path.open("rb") as stream:return hashlib.file_digest(stream,"sha256").hexdigest()

def pin(root):
    raw=regular(root,"access.sha256").read_bytes()
    check(re.fullmatch(rb"[a-fA-F0-9]{64}(?:\r?\n)?",raw),"invalid access.sha256 format")
    return raw.strip().decode("ascii").lower()

def verify(package,instance=None):
    rows=regular(package,"SHA256SUMS").read_text("ascii").splitlines()
    sums={}
    for row in rows:
        h,sep,name=row.partition("  ")
        check(sep and re.fullmatch("[0-9a-f]{64}",h) and name in FILES and name not in sums,"unexpected manifest entry")
        sums[name]=h
    check(sums.keys()==FILES,"incomplete manifest")
    for name,expected in sums.items():
        check(digest(regular(package,name))==expected,"update file differs: "+name)
    access=sums["plugins/qideng-access.jar"]
    check(pin(package)==access,"release does not pin the bundled Access jar")
    if instance is not None:
        check(regular(instance,"qideng.instance").read_text("utf8").strip()=="qideng-paper-26.3","wrong instance")
        regular(instance,"ops/Offline.ps1")
        for name in sorted(PLUGINS):
            check(digest(regular(instance,"server/"+name))==sums[name],"installed jar differs: "+name)
        check(pin(instance/"server")==access,"stale server/access.sha256; install it together with the verified Access jar")
    return access

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--instance",type=Path,help="existing Qideng instance root, containing qideng.instance")
    args=parser.parse_args()
    try:
        value=verify(HERE,None if args.instance is None else args.instance.absolute())
    except (ValueError,OSError) as error:
        sys.exit("CHECK FAILED: "+str(error))
    print("PASS", "release + installed" if args.instance else "release", "14 plugins, access.sha256",value)
