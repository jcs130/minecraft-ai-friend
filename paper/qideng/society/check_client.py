"""Offline 26.3 client codec check. Supply the existing local distribution and test metadata."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE=Path(__file__).resolve().parent
parser=argparse.ArgumentParser()
parser.add_argument("--jar",required=True,type=Path)
parser.add_argument("--version",required=True,type=Path)
parser.add_argument("--libraries",required=True,type=Path)
parser.add_argument("--samples",required=True,type=Path)
args=parser.parse_args()
manifest=json.loads(args.version.read_text("utf8"))
digest="e877b6a07acd633fb3bb475002175cec036e7b87"
if manifest["id"]!="26.3" or hashlib.sha1(args.jar.read_bytes()).hexdigest()!=digest:
    raise ValueError("Use the original Java 26.3 distribution")
libraries=args.libraries.resolve(strict=True)
cp=[args.jar.resolve(strict=True)]
for item in manifest["libraries"]:
    artifact=item["downloads"]["artifact"]
    path=(libraries/artifact["path"]).resolve()
    if libraries not in path.parents:
        raise ValueError("Out of bounds")
    if not path.is_file():
        continue  # Other platforms
    if hashlib.sha1(path.read_bytes()).hexdigest()!=artifact["sha1"]:
        raise ValueError(path.name)
    if "natives-" in item["name"] and item["name"].endswith(("-arm64","-x86")):
        continue
    cp.append(path)
jdk=Path(os.environ["JAVA_HOME"])/"bin" if "JAVA_HOME" in os.environ else Path("")
release=HERE.parent/"cloud/release"
with tempfile.TemporaryDirectory() as td:
    tmp=Path(td)
    hosts=tmp/"localhost"
    hosts.write_text("127.0.0.1 localhost\n::1 localhost\n","ascii")
    path=os.pathsep.join(p.as_posix() for p in [tmp,*cp])
    if any(c in path for c in ('"',chr(10),chr(13))):
        raise ValueError("Invalid classpath")
    file=tmp/"classpath"
    file.write_text('-cp\n"'+path+'"\n',"utf8")
    subprocess.run([jdk/"javac","-proc:none","--release","25","-encoding","UTF-8","@"+str(file),
                    "-d",tmp,HERE/"it/SkinWire.java"],cwd=tmp,check=True)
    subprocess.run([jdk/"java","-ea","-Xmx1G","-XX:ActiveProcessorCount=2","-Djava.awt.headless=true",
                    "-Djdk.net.hosts.file="+str(hosts),"--enable-native-access=ALL-UNNAMED","@"+str(file),
                    "SkinWire",args.samples.resolve(strict=True),release/"qideng-folk-26.3.zip",
                    release/"qideng-sky-26.3.zip"],check=True,cwd=tmp,timeout=120)
