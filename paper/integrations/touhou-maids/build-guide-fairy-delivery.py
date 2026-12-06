"""Build the guide travel and conversation overlay over the pinned live bridge.

The deployed 0.1.83 bridge supplies the existing speech and body actions.
Only the travel, addressing and guide classes and the plugin version are updated.
"""
import argparse
import hashlib
import os
import subprocess
import tempfile
import zipfile
from pathlib import Path

BASE_SHA256 = "56118b0db4491d97b4e550d332dc05d4a8d6899fb28ec61fa0ebf97a9ada4165"
VERSION = "0.1.84-guide-fairy-v3"
CLASSES = ("GuideCompanions", "HybridMaidPlugin", "MaidAddressing", "NativeMaidNearbyChat", "NativeMaidOwnerTravel")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--baseline", type=Path, required=True)
    p.add_argument("--classpath-file", type=Path, required=True)
    p.add_argument("--javac", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    a = p.parse_args()
    if a.baseline.resolve() == a.output.resolve():
        raise ValueError("Output cannot replace the build baseline")
    actual = hashlib.sha256(a.baseline.read_bytes()).hexdigest()
    if actual != BASE_SHA256:
        raise ValueError(f"Unexpected baseline sha256={actual}")
    root = Path(__file__).parent
    package = "local/tlmcompat/hybrid/"
    a.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=a.output.parent, prefix="guide-delivery-build-") as tmp:
        temp = Path(tmp)
        cp = os.pathsep.join([str(a.baseline.resolve()), a.classpath_file.read_text(encoding="utf-8-sig").strip()])
        sources = [str(root / "hybrid-src" / package / (c + ".java")) for c in CLASSES]
        args = ["--release", "21", "-encoding", "UTF-8", "-proc:none", "-classpath", cp, "-d", str(temp / "classes")] + sources
        options = temp / "javac.args"
        options.write_text("\n".join('"' + s.replace("\\", "/") + '"' for s in args), encoding="utf-8")
        subprocess.run([str(a.javac), "-J-Duser.language=en", "@" + str(options)], check=True)
        compiled = {f.relative_to(temp / "classes").as_posix(): f.read_bytes() for f in (temp / "classes").rglob("*.class")}
        def replaced(name):
            return any(name == package + c + ".class" or name.startswith(package + c + "$") for c in CLASSES)

        if not all(package + c + ".class" in compiled for c in CLASSES) or not all(map(replaced, compiled)):
            raise ValueError("Build did not produce exactly the expected class families")
        with zipfile.ZipFile(a.baseline) as old, zipfile.ZipFile(a.output, "x", zipfile.ZIP_DEFLATED) as new:
            for e in old.infolist():
                if replaced(e.filename):
                    continue
                content = old.read(e.filename)
                if e.filename == "plugin.yml":
                    lines = content.decode("utf-8").splitlines()
                    if sum(line.startswith("version:") for line in lines) != 1:
                        raise ValueError("Expected exactly one plugin version")
                    content = ("\n".join("version: " + VERSION if line.startswith("version:") else line for line in lines) + "\n").encode("utf-8")
                new.writestr(e, content)
            for name, content in sorted(compiled.items()):
                info = zipfile.ZipInfo(name, (2026, 12, 6, 10, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                new.writestr(info, content)
        with zipfile.ZipFile(a.baseline) as old, zipfile.ZipFile(a.output) as new:
            untouched = [n for n in old.namelist() if n != "plugin.yml" and not replaced(n)]
            if not all(old.read(n) == new.read(n) for n in untouched):
                raise ValueError("An unrelated baseline entry changed")
        print(f"{a.output.name}: {hashlib.sha256(a.output.read_bytes()).hexdigest()}; {len(untouched)} entries preserved")


if __name__ == "__main__":
    main()
