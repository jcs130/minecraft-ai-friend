"""Build the tested native maid voice preview classes over the reviewed bridge."""

import argparse
import hashlib
import os
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

from build_voice_assets import copy_zip, zip_write

BASE_SHA256 = "0d51948773f42f882e89a75af61574ea9da2da1c2829fd58cfb4bff73e51e0b1"
PACK_SHA256 = "307c57f89678a90cf658b96cdaa265bdd1d272507901c497a97d39746b96664a"
PACKAGE = "local/tlmcompat/hybrid"
CLASSES = ("MaidVoicePreviewEvent", "MaidVoiceResourcePack", "NativeCosmeticsMenu")
EXISTING = {"MaidVoiceResourcePack.class", "NativeCosmeticsMenu.class", "NativeCosmeticsMenu$View.class"}
ADDED = ("MaidVoiceResourcePack$Offer.class", "MaidVoicePreviewEvent.class", "MaidVoiceResourcePack$Preview.class")


def compile_preview(args, work):
    root = Path(__file__).resolve().parent
    classes = work / "classes"
    dependencies = args.classpath_file.read_text(encoding="utf-8-sig").strip()
    classpath = os.pathsep.join((str(args.baseline.resolve()), dependencies))
    sources = [str(root / "hybrid-src" / PACKAGE / (name + ".java")) for name in CLASSES]
    command = ["-encoding", "UTF-8", "--release", "21", "-proc:none", "-classpath", classpath,
               "-d", str(classes), *sources]
    options = work / "javac.args"
    options.write_text("\n".join('"' + item.replace("\\", "/") + '"' for item in command), encoding="utf-8")
    subprocess.run([str(args.javac), "@" + str(options)], check=True)
    output = {file.name: file.read_bytes() for file in (classes / PACKAGE).glob("*.class")}
    if output.keys() != EXISTING.union(ADDED):
        raise ValueError("Compiled voice class set differs from the reviewed overlay")
    return output


def assemble(args, classes, resource_pack, target):
    changes = {f"{PACKAGE}/{name}": classes[name] for name in EXISTING}
    changes["maid-java-voice.zip"] = resource_pack
    with ZipFile(args.baseline) as old:
        descriptor = old.read("plugin.yml")
        version = b"version: 0.1.85-guide-fairy-v4"
        if descriptor.count(version) != 1:
            raise ValueError("Unexpected bridge descriptor")
        changes["plugin.yml"] = descriptor.replace(version, b"version: 0.1.86-maid-voice-picker")
        if any(f"{PACKAGE}/{name}" in old.namelist() for name in ADDED):
            raise ValueError("New class entries already exist in the baseline")
    copy_zip(args.baseline, target, changes)
    with ZipFile(target, "a") as jar:
        for name in ADDED:
            zip_write(jar, f"{PACKAGE}/{name}", classes[name])
    with ZipFile(args.baseline) as old, ZipFile(target) as new:
        excluded = {"plugin.yml", "maid-java-voice.zip", *(f"{PACKAGE}/{name}" for name in EXISTING)}
        if new.testzip() or any(old.read(name) != new.read(name) for name in set(old.namelist()) - excluded):
            raise ValueError("An unrelated bridge entry changed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("baseline", "classpath-file", "javac", "resource-pack", "output"):
        parser.add_argument("--" + arg, type=Path, required=True)
    args = parser.parse_args()
    if hashlib.sha256(args.baseline.read_bytes()).hexdigest() != BASE_SHA256:
        raise ValueError("Unexpected guide bridge baseline")
    resource_pack = args.resource_pack.read_bytes()
    if hashlib.sha256(resource_pack).hexdigest() != PACK_SHA256:
        raise ValueError("Unexpected preview resource pack")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent, prefix="maid-voice-build-") as directory:
        work = Path(directory)
        compiled = compile_preview(args, work)
        candidate = work / "candidate.jar"
        assemble(args, compiled, resource_pack, candidate)
        with args.output.open("xb") as output:
            output.write(candidate.read_bytes())
    print(hashlib.sha256(args.output.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
