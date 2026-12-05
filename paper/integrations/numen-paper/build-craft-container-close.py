"""Allow chest-layout CraftContainer menus in pinned numen_hosted GuiOps.checkClose."""
from pathlib import Path
import argparse
import copy
import hashlib
import json
import os
import subprocess
import zipfile

BASELINE_SHA256 = "f898f4945efb74fd210aff2924722f4d7ef4e7fc21efe8f1b3c10bcbe9281f0e"
ENTRY = "com/dwinovo/numen/hosted/tools/GuiOps.class"

p = argparse.ArgumentParser(description=__doc__)
for name in ("baseline", "libraries", "jdk", "output"):
    p.add_argument("--" + name, type=Path, required=True)
a = p.parse_args()

sha = lambda file: hashlib.sha256(file.read_bytes()).hexdigest()
assert sha(a.baseline) == BASELINE_SHA256, "Unreviewed numen_hosted baseline artifact"
out = a.output.resolve()
out.mkdir(parents=True, exist_ok=False)
dependencies = [a.libraries / f"org/ow2/asm/{name}/9.10.1/{name}-9.10.1.jar"
                for name in ("asm", "asm-tree", "asm-analysis")]
assert all(file.is_file() for file in dependencies), "ASM 9.10.1 libraries missing"

source = Path(__file__).resolve().parent / "patches/CraftContainerSafeClosePatch.java"
cp = os.pathsep.join(map(str, dependencies))
subprocess.run([str(a.jdk / "bin/javac.exe"), "-proc:none", "--release", "21", "-cp", cp, "-d", str(out), str(source)], check=True)
with zipfile.ZipFile(a.baseline) as before:
    (out / "before.class").write_bytes(before.read(ENTRY))
subprocess.run([str(a.jdk / "bin/java.exe"), "-cp", str(out) + os.pathsep + cp,
                "CraftContainerSafeClosePatch", str(out / "before.class"), str(out / "after.class")], check=True)

target = out / "numen_hosted-1.21.1-0.1.5-hosted.2-craftclose1.jar"
with zipfile.ZipFile(a.baseline) as before, zipfile.ZipFile(target, "x", zipfile.ZIP_DEFLATED) as after:
    descriptor = before.read("paper-plugin.yml")
    assert descriptor.count(b"version: '0.1.5-hosted.2-flee-progress'") == 1
    for info in before.infolist():
        data = before.read(info.filename)
        if info.filename == ENTRY:
            data = (out / "after.class").read_bytes()
        elif info.filename == "paper-plugin.yml":
            data = descriptor.replace(b"version: '0.1.5-hosted.2-flee-progress'",
                                      b"version: '0.1.5-hosted.2-flee-progress-craftclose1'")
        after.writestr(copy.copy(info), data)

with zipfile.ZipFile(a.baseline) as before, zipfile.ZipFile(target) as after:
    changed = [name for name in before.namelist() if before.read(name) != after.read(name)]
    assert set(before.namelist()) == set(after.namelist()) and set(changed) == {ENTRY, "paper-plugin.yml"}

receipt = {
    "artifact": target.name,
    "sha256": sha(target),
    "baselineSha256": sha(a.baseline),
    "sourceSha256": sha(source),
    "changedEntries": changed,
    "otherEntriesPreserved": len(before.namelist()) - len(changed),
    "productionChanged": False,
}
(out / "build.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
print(json.dumps(receipt))
