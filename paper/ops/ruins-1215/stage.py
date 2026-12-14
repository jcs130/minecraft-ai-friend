"""Reproduce the runtime-only source adaptations in a new directory, never update a live service."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
HYBRID = HERE.parents[1] / "integrations/touhou-maids/hybrid-src/local/tlmcompat/hybrid"
RELEASE = "02a318ee518e101e047d82235af955eba2b566ccd023802a7c398cbd354c906c"


def verify(data, expected, label):
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"{label} digest mismatch, rebase before staging")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--npc", required=True, type=Path, help="deployed npc.py source")
    parser.add_argument("--out", required=True, type=Path, help="new isolated directory")
    parser.add_argument("--bridge", type=Path, help="optional 0.1.94 base jar")
    parser.add_argument("--javac", type=Path)
    parser.add_argument("--classpath", type=Path, help="text file containing the dependency class path")
    args = parser.parse_args()
    out = args.out.resolve()
    pins = json.loads((HERE / "pins.json").read_text("utf8"))
    if args.bridge:
        if not args.javac or not args.classpath:
            parser.error("building the bridge requires --javac and --classpath")
        verify(args.bridge.read_bytes(), RELEASE, "0.1.94")
    out.mkdir(parents=True, exist_ok=False)
    for name in ("npc.py", "NativeMaidBodyActions.java", "NativeMaidCompanionSupport.java"):
        src = args.npc if name == "npc.py" else HYBRID / name
        raw = src.read_bytes().replace(b"\r\n", b"\n")
        verify(raw, pins[name]["base"], name)
        target = out / name
        target.write_bytes(raw)
        patch = (HERE / (name + ".diff")).read_bytes().replace(b"\r\n", b"\n")
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--unidiff-zero", "--whitespace=nowarn", "-"],
                       cwd=out, input=patch, check=True)
        verify(target.read_bytes(), pins[name]["out"], "output " + name)
    (out / "GuardTactics.java").write_bytes((HYBRID / "GuardTactics.java").read_bytes())
    if args.bridge:
        build(args, out)


def build(args, out):
    import os
    import zipfile
    classes = out / "classes"
    cp = str(args.bridge.resolve()) + os.pathsep + args.classpath.read_text("utf8").strip()
    argfile = out / "build.args"
    opts = ["-proc:none", "-implicit:none", "--release", "21", "-encoding", "UTF-8",
            "-classpath", cp, "-d", str(classes), *map(str, sorted(out.glob("*.java")))]
    argfile.write_text("\n".join('"' + arg.replace("\\", "/") + '"' for arg in opts), "utf8")
    subprocess.run([args.javac, "@" + str(argfile)], check=True)
    overlay = {f.relative_to(classes).as_posix(): f.read_bytes() for f in classes.rglob("*.class")}
    dest = out / "QiandengjiMaidBridge-0.1.95-trial-guard.jar"
    with zipfile.ZipFile(args.bridge) as src, zipfile.ZipFile(dest, "x") as jar:
        for name in sorted(set(src.namelist()) | set(overlay)):
            buf = overlay[name] if name in overlay else src.read(name)
            if name == "plugin.yml":
                if buf.count(b"0.1.94-body-asr") != 1:
                    raise ValueError("unexpected bridge version")
                buf = buf.replace(b"0.1.94-body-asr", b"0.1.95-trial-guard")
            jar.writestr(zipfile.ZipInfo(name), buf, compress_type=zipfile.ZIP_DEFLATED)
    print(dest.name, hashlib.sha256(dest.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
