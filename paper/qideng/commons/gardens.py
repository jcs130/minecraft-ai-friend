"""Exercise every plot coordinate and a new, disposable SQLite registry. No server or accounts."""
from pathlib import Path
import argparse, os, subprocess, sys, tempfile, zipfile

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import build

def main(cache):
    archives=build.prepare(cache)
    jar=ROOT/"commons/build/qideng-commons.jar"
    assert jar.is_file(),"build QidengCommons first"
    with tempfile.TemporaryDirectory(prefix="parcels-",dir=cache) as tmp:
        base=Path(tmp)
        entries=[str(base),str(jar)]
        for archive in archives:
            with zipfile.ZipFile(archive) as bundle:
                for path in bundle.namelist():
                    if path.startswith("META-INF/libraries/") and path.endswith(".jar"):
                        target=base/Path(path).name
                        if target.exists():continue
                        target.write_bytes(bundle.read(path))
                        entries.append(str(target))
        cp=os.pathsep.join(entries)
        spec=base/"classpath"
        spec.write_text('-cp\n"'+cp.replace(chr(92),'/')+'"\n',encoding='utf-8')
        subprocess.run([build.jdk("javac"),"--release","25","-proc:none","-encoding","UTF-8","-d",base,
                        "@"+str(spec),ROOT/"commons/it/GardenTest.java",ROOT/"commons/it/FootpathTest.java"],check=True)
        subprocess.run([build.jdk("java"),"@"+str(spec),"city.qideng.commons.FootpathTest"],check=True)
        subprocess.run([build.jdk("java"),"--enable-native-access=ALL-UNNAMED","-Djava.io.tmpdir="+str(base),
                        "@"+str(spec),"city.qideng.commons.GardenTest",base],check=True)
if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--cache",type=Path,default=ROOT/".lab")
    main(p.parse_args().cache.resolve())
