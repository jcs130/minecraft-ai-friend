"""Run the isolated reply contract against the built Society jar and pinned Gson."""
from pathlib import Path
import argparse, os, subprocess, sys, tempfile, zipfile
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
import build

def run(cache):
    code=Path(__file__).with_name('AdviceTest.java')
    jar=(ROOT/'society/build/qideng-society.jar').resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        gson=Path(tmp)/"gson.jar"
        for archive in build.prepare(cache):
            with zipfile.ZipFile(archive) as z:
                names=[n for n in z.namelist() if n.startswith("META-INF/libraries/com/google/code/gson/gson/") and n.endswith(".jar")]
                if names:
                    assert len(names)==1
                    gson.write_bytes(z.read(names[0]))
                    break
        cp=os.pathsep.join((str(jar),str(gson.resolve(strict=True)),tmp))
        subprocess.run([build.jdk("javac"),"-proc:none","-encoding","UTF-8","-cp",cp,"-d",tmp,str(code)],check=True)
        subprocess.run([build.jdk("java"),"-cp",cp,"city.qideng.society.AdviceTest"],check=True)

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--cache",type=Path,required=True)
    run(p.parse_args().cache.resolve())
