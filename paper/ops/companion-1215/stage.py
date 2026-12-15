"""Build the original server bridge with a companion API, without rewriting live files."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import zipfile

HERE = Path(__file__).resolve().parent
PREFIX = "local/tlmcompat/hybrid/"
BASE = "70ca1e6f0fcde61e3e197a6e8648a762cfd38bde9188efbae07d19ac5b3782bf"
VERSION = "0.1.96-companion"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify(data, expected, label):
    if sha(data) != expected:
        raise ValueError("mismatch, rebase first: " + label)


def compile_java(args, name, sources):
    target = args.out / name
    target.mkdir()
    cp = str(args.bridge.resolve()) + os.pathsep + args.classpath.read_text("utf8").strip()
    argv = ["-proc:none", "-implicit:none", "--release", "21", "-encoding", "UTF-8",
            "-classpath", cp, "-d", target, *sources]
    f = target.with_suffix(".args")
    f.write_text("\n".join('"' + str(item).replace("\\", "/") + '"' for item in argv), "utf8")
    subprocess.run([args.javac, "-J-Xmx768m", "@" + str(f)], check=True)
    return {p.relative_to(target).as_posix(): p.read_bytes() for p in sorted(target.rglob("*.class"))}


def descriptor(data):
    existing = (b"  qdmaid:\n"
                b"    description: Native maid and Agent interface\n"
                b"    usage: /qdmaid help\n")
    if data.count(existing) != 1 or data.count(b"version: 0.1.95-trial-guard") != 1:
        raise ValueError("unknown descriptor")
    updated = (b"  qdmaid:\n"
               b"    aliases: [qdcompanion]\n"
               b"    description: Companion and Agent interface\n"
               b"    usage: /qdcompanion help\n")
    return data.replace(existing, updated).replace(b"0.1.95-trial-guard", VERSION.encode())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("bridge", "sources", "classpath", "javac", "out"):
        parser.add_argument("--" + field, required=True, type=Path)
    args = parser.parse_args()
    verify(args.bridge.read_bytes(), BASE, "0.1.95 bridge")
    pins = json.loads((HERE / "pins.json").read_text("utf8"))
    args.out = args.out.resolve()
    args.out.mkdir(parents=True, exist_ok=False)
    src = args.out / "sources"
    src.mkdir()
    for name, pin in pins.items():
        data = (args.sources / name).read_bytes().replace(b"\r\n", b"\n")
        verify(data, pin["base"], name)
        (src / name).write_bytes(data)
    inputs = sorted(src.glob("*.java"))
    reference = compile_java(args, "baseline", inputs)
    with zipfile.ZipFile(args.bridge) as old:
        owned = {k for k in old.namelist() if k.startswith(PREFIX) and k.endswith(".class")
                 and k[len(PREFIX):].split("$")[0].removesuffix(".class") + ".java" in pins}
        if reference.keys() != owned or any(old.read(name) != body for name, body in reference.items()):
            raise ValueError("baseline bytecode differs, abort")
        for name, pin in pins.items():
            patch = (HERE / (name + ".diff")).read_bytes().replace(b"\r\n", b"\n")
            subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--unidiff-zero",
                            "--whitespace=nowarn", "-"], cwd=src, input=patch, check=True)
            verify((src / name).read_bytes(), pin["out"], "patched " + name)
        update = compile_java(args, "candidate", inputs)
        if update.keys() != reference.keys():
            raise ValueError("unexpected class membership")
        update["plugin.yml"] = descriptor(old.read("plugin.yml"))
        dest = args.out / ("QiandengjiMaidBridge-" + VERSION + ".jar")
        with zipfile.ZipFile(dest, "x") as jar:
            for key in sorted(old.namelist()):
                info = zipfile.ZipInfo(key, (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                jar.writestr(info, update.get(key, old.read(key)), compress_type=zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(dest) as chk:
            if chk.testzip() or chk.namelist() != sorted(old.namelist()):
                raise ValueError("corrupt jar")
            changes = [k for k in chk.namelist() if old.read(k) != chk.read(k)]
            if not set(changes) <= update.keys():
                raise ValueError("unrelated resource changed")
            proof = dict(version=VERSION, baseSha256=BASE, sha256=sha(dest.read_bytes()),
                         sourcesMatched=len(pins), classesMatched=len(reference), changes=changes,
                         unchanged=len(chk.namelist())-len(changes))
            (args.out / "proof.json").write_text(json.dumps(proof, indent=2) + "\n", "utf8")
            print("Verified baseline classes", len(reference), "changed", len(changes))
            print(VERSION, proof["sha256"])


if __name__ == "__main__":
    main()
