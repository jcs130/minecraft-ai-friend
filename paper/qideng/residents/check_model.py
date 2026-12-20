"""Exercise the planner and a local synthetic chat-completions server. No player or model data."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build import ROOT, build, jdk, prepare


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".lab")
    cache = parser.parse_args().cache.resolve()
    plugin = build("residents", cache)
    paper, _ = prepare(cache)
    with tempfile.TemporaryDirectory(dir=plugin.parent) as tmp:
        classes = Path(tmp)
        lib = classes / "json-simple.jar"
        with zipfile.ZipFile(paper) as bundle:
            lib.write_bytes(bundle.read(next(n for n in bundle.namelist() if n.endswith("/json-simple-1.1.1.jar"))))
        cp = os.pathsep.join(map(str, [classes, lib, plugin]))
        test = ROOT / "residents/src/test/java/city/qideng/residents/SelectorCheck.java"
        subprocess.run([jdk("javac"), "--release", "25", "-encoding", "UTF-8",
                        "-cp", cp, "-d", classes, test], check=True)
        subprocess.run([jdk("java"), "-cp", cp, "city.qideng.residents.SelectorCheck"], check=True)
