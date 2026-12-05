"""Build a pinned FAWE chunk-ticket + item-adapter candidate for hybrid 1.21.1 servers."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import re
import subprocess
import zipfile

BASELINE_SHA256 = "dc3ed55005e71bc298a82ecb2ac23a03a36a288e78b7be48d7b5d61f030884b2"
ENTRY = "com/sk89q/worldedit/bukkit/adapter/impl/fawe/v1_21_R1/PaperweightPlatformAdapter.class"
HELPER = "org/afuhome/compat/HybridChunkTickets.class"

root = Path(__file__).resolve().parent
p = argparse.ArgumentParser(description=__doc__)
for key in ("baseline", "paper", "libraries", "jdk", "output"):
    p.add_argument("--" + key, type=Path, required=True)
a = p.parse_args()

sha = lambda file: hashlib.sha256(file.read_bytes()).hexdigest()
assert sha(a.baseline) == BASELINE_SHA256, "Unreviewed FAWE 2.16.1-qd-hybrid1 baseline artifact"
assert not a.output.exists(), "Use a fresh output directory"
a.output.mkdir(parents=True)
classes = a.output / "classes"
classes.mkdir()

cp = os.pathsep.join(str(x) for x in [a.baseline, a.paper, *sorted(a.libraries.rglob("*.jar"))])
sources = [root / "HybridTicketPatch.java", root / "src/org/afuhome/compat/HybridChunkTickets.java"]
args = ["-proc:none", "--release", "21", "-encoding", "UTF-8", "-cp", cp, "-d", str(classes), *map(str, sources)]
argfile = a.output / "compile.args"
argfile.write_text("\n".join('"' + s.replace("\\", "/") + '"' for s in args), encoding="utf8")
subprocess.run([str(a.jdk / "bin/javac.exe"), "-J-Duser.language=en", "@" + str(argfile)], check=True)

class_files = sorted(str(f.relative_to(classes)).replace("\\", "/") for f in classes.rglob("*.class"))
assert set(class_files) == {"HybridTicketPatch.class", HELPER}, f"Unexpected classes: {class_files}"

with zipfile.ZipFile(a.baseline) as z:
    (a.output / "before.class").write_bytes(z.read(ENTRY))

runargs = ["-cp", str(classes) + os.pathsep + cp, "HybridTicketPatch",
           str(a.output / "before.class"), str(a.output / "after.class")]
runfile = a.output / "patch.args"
runfile.write_text("\n".join('"' + s.replace("\\", "/") + '"' for s in runargs), encoding="utf8")
subprocess.run([str(a.jdk / "bin/java.exe"), "@" + str(runfile)], check=True)

patched_bytes = (a.output / "after.class").read_bytes()
assert b"ChunkHolderManager" not in patched_bytes, "ChunkHolderManager reference remains in patched class"

target = a.output / "FastAsyncWorldEdit-2.16.1-qd-hybrid2.jar"
with zipfile.ZipFile(a.baseline) as before, zipfile.ZipFile(target, "x", zipfile.ZIP_DEFLATED) as after:
    assert HELPER not in before.namelist()
    for info in before.infolist():
        data = before.read(info)
        if info.filename == ENTRY:
            data = patched_bytes
        if info.filename in ("plugin.yml", "paper-plugin.yml"):
            data, n = re.subn(rb"(?m)^version:[^\r\n]*", b"version: 2.16.1-qd-hybrid2", data)
            assert n == 1
        after.writestr(info, data)
    item = zipfile.ZipInfo(HELPER, (2026, 12, 5, 0, 0, 0))
    item.compress_type = zipfile.ZIP_DEFLATED
    after.writestr(item, (classes / HELPER).read_bytes())

with zipfile.ZipFile(a.baseline) as before, zipfile.ZipFile(target) as after:
    changes = [n for n in before.namelist() if before.read(n) != after.read(n)]
    assert ENTRY in changes and set(changes) <= {ENTRY, "plugin.yml", "paper-plugin.yml"}
    assert set(after.namelist()) - set(before.namelist()) == {HELPER}
    assert len(after.namelist()) == len(set(after.namelist()))

report = {
    "artifact": target.name,
    "baselineSha256": sha(a.baseline),
    "candidateSha256": sha(target),
    "changed": changes,
    "added": [HELPER],
    "productionWrites": False,
}
(a.output / "build.json").write_text(json.dumps(report, indent=2), encoding="utf8")
print(json.dumps(report))
