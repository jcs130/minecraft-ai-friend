"""A/B test an extracted, byte-identical GuardSpawn.class on a new local Paper instance.

Requires a populated Paper library cache and a built guild jar, no player identities or atlas.
"""
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
sys.path.insert(0,str(ROOT/"core/it"))
from lab import Lab, options
from build import jdk

PACKAGE="city/qideng/guild/"
CLASS=PACKAGE+"GuardSpawn.class"


def main():
    args=options()
    jar=ROOT/"guild/build/qideng-guild.jar"
    libs=sorted((args.cache/"libraries").rglob("*.jar"))
    if not any(p.name.startswith("paper-api-26.3.") for p in libs):
        raise RuntimeError("prepare the #277 lab cache first")
    with zipfile.ZipFile(jar) as src:
        guard=src.read(CLASS)
        assert not any("RosterLab" in s for s in src.namelist())
    print("GuardSpawn",hashlib.sha256(guard).hexdigest(),flush=True)
    with tempfile.TemporaryDirectory(prefix="qideng-roster-") as td:
        tmp=Path(td)
        # Compile with a manifest classpath to avoid the Windows command line length limit.
        cp=tmp/"deps.jar"
        with zipfile.ZipFile(cp,"w") as z:
            value="Class-Path: "+" ".join(p.resolve().as_uri() for p in [jar,*libs])
            lines="\r\n ".join(value[i:i+69] for i in range(0,len(value),69))
            z.writestr("META-INF/MANIFEST.MF","Manifest-Version: 1.0\r\n"+lines+"\r\n\r\n")
        subprocess.run([jdk("javac"),"--release","25","-proc:none","-encoding","UTF-8",
                        "-cp",cp,"-d",tmp,HERE/"RosterLab.java"],check=True)
        target=tmp/"roster-lab.jar"
        with zipfile.ZipFile(target,"w") as z:
            z.writestr("plugin.yml","name: QidengRosterLab\nversion: '1'\napi-version: '26.3'\nmain: city.qideng.guild.RosterLab\n")
            z.writestr(CLASS,guard)
            z.write(tmp/PACKAGE/"RosterLab.class",PACKAGE+"RosterLab.class")
        lab=Lab(args,[target])
        assert lab.home.resolve().parent==args.cache and lab.home.name.startswith("qd-")
        path=lab.home/"server.properties"
        text=path.read_text("ascii")
        assert "difficulty=peaceful" in text
        path.write_text(text.replace("difficulty=peaceful","difficulty=normal"),"ascii")
        with lab.run():
            result=lab.wait("ROSTER complete|ROSTER failed",90)
            assert "pairs=4000" in result and result.endswith(" fixedExtras=0"),result
        print("PASS",result,flush=True)


if __name__=="__main__":main()
