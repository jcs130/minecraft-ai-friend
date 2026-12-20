"""Run the isolated decision and diary checks using the populated Paper cache and the tested JAR."""
import argparse
from pathlib import Path
import os
import subprocess
import tempfile

HERE=Path(__file__).resolve().parent
parser=argparse.ArgumentParser()
parser.add_argument("--cache",type=Path,default=HERE.parent/".lab")
args=parser.parse_args()
jdk=Path(os.environ["JAVA_HOME"])/"bin" if "JAVA_HOME" in os.environ else Path("")
deps=[HERE/"build/qideng-society.jar"]
for name in ("gson-*.jar","slf4j-api-*.jar","sqlite-jdbc-*.jar"):
    jar,=list((args.cache/"libraries").rglob(name))
    deps.append(jar)
with tempfile.TemporaryDirectory() as tmp:
    cp=os.pathsep.join([tmp,*map(str,deps)])
    subprocess.run([jdk/"javac","--release","25","-proc:none","-encoding","UTF-8","-cp",cp,
                    "-d",tmp,HERE/"it/Guards.java"],check=True)
    subprocess.run([jdk/"java","-ea","-cp",cp,"city.qideng.society.Guards",tmp],check=True)
