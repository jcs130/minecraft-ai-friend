"""Build Guide Fairy unified 24-block speech delivery overlay over the pinned live bridge.

Baseline is the deployed 0.1.82-npc-pcm-stream JAR (sha256 3a90d29d...).
Only NativeMaidBodyActions (and its nested classes) and plugin.yml version are updated;
every other entry (including NativeMaidSpeech) is preserved byte-for-byte.
"""
import argparse
import hashlib
import os
import subprocess
import tempfile
import zipfile
from pathlib import Path

BASE_SHA256 = "3a90d29d878f0f7dce8d1e07a0ddbdbe1e8b5f2a6e9638d9aa8860b50bc9ab66"
VERSION = "0.1.83-guide-fairy-delivery"
CLASSES = ("NativeMaidBodyActions",)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--baseline", type=Path, required=True)
    p.add_argument("--classpath-file", type=Path, required=True)
    p.add_argument("--javac", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    a = p.parse_args()
    assert a.baseline.resolve() != a.output.resolve()
    actual = hashlib.sha256(a.baseline.read_bytes()).hexdigest()
    assert actual == BASE_SHA256, f"Unexpected baseline sha256={actual}"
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
        replaced = lambda name: any(name == package + c + ".class" or name.startswith(package + c + "$") for c in CLASSES)
        assert all(package + c + ".class" in compiled for c in CLASSES), "Expected classes were not built"
        with zipfile.ZipFile(a.baseline) as old, zipfile.ZipFile(a.output, "w", zipfile.ZIP_DEFLATED) as new:
            for e in old.infolist():
                if replaced(e.filename):
                    continue
                content = old.read(e.filename)
                if e.filename == "plugin.yml":
                    content = ("\n".join("version: " + VERSION if s.startswith("version:") else s for s in content.decode().splitlines()) + "\n").encode()
                new.writestr(e, content)
            for name, content in sorted(compiled.items()):
                info = zipfile.ZipInfo(name, (2026, 12, 6, 10, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                new.writestr(info, content)
        with zipfile.ZipFile(a.baseline) as old, zipfile.ZipFile(a.output) as new:
            untouched = [n for n in old.namelist() if n != "plugin.yml" and not replaced(n)]
            assert all(old.read(n) == new.read(n) for n in untouched)
        print(f"{a.output.name}: {hashlib.sha256(a.output.read_bytes()).hexdigest()}; {len(untouched)} entries preserved")


if __name__ == "__main__":
    main()
