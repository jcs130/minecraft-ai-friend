"""Compare a trusted SDK archive against its bundled World and an installed SDK. Python 3.11+."""
from pathlib import Path
import hashlib
import json
import sys
import tarfile

def manifest(src, prefix):
    files = {}
    with tarfile.open(src, "r|gz") as archive:
        for m in archive:
            if not m.name.startswith(prefix) or m.isdir():
                continue
            rel = m.name[len(prefix):]
            if not m.isfile() or not rel or rel in files or ".." in rel.split("/") or "\\" in rel or ":" in rel or rel.startswith("/"):
                raise ValueError(f"Unexpected archive entry {m.name}")
            with archive.extractfile(m) as data:
                files[rel] = hashlib.file_digest(data, "sha256").hexdigest()
    if "dist/build.json" not in files or "package.json" not in files:
        raise ValueError("Missing SDK build manifest or package")
    return files

def compare(expected, actual):
    return {k: names[:12] for k, names in [
        ("missing", sorted(expected.keys() - actual.keys())),
        ("extra", sorted(actual.keys() - expected.keys())),
        ("changed", sorted(f for f in expected.keys() & actual.keys() if expected[f] != actual[f])),
    ]}

def run():
    if len(sys.argv) != 6:
        raise SystemExit("usage: verify-body-distributions.py SDK.tgz WORLD.tgz INSTALLED_SDK SDK_SHA256 WORLD_SHA256")
    sdk, world, installed = map(Path, sys.argv[1:4])
    for path, expected in zip((sdk, world), sys.argv[4:6], strict=True):
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected.lower():
                raise ValueError(f"Archive checksum mismatch for {path.name}")
    ref = manifest(sdk, "package/")
    nested = manifest(world, "package/node_modules/agent-mc-world/")
    normalized = []
    unpacked = {}
    for f in ref:
        member = installed / f
        if member.is_file() and member.resolve().is_relative_to(installed.resolve()):
            with member.open("rb") as data:
                unpacked[f] = hashlib.file_digest(data, "sha256").hexdigest()
            if unpacked[f] != ref[f] and f.startswith("bin/") and f.endswith(".mjs"):
                # npm may remove CR immediately before the first hashbang LF.
                contents = member.read_bytes()
                if contents.startswith(b"#!") and hashlib.sha256(contents.replace(b"\n", b"\r\n", 1)).hexdigest() == ref[f]:
                    normalized.append(f)
                    unpacked[f] = ref[f]
    result = dict(coreFiles=len(ref), nestedFiles=len(nested), checkedInstalledFiles=len(unpacked),
                  buildHash=ref["dist/build.json"], world=compare(ref, nested), consumer=compare(ref, unpacked),
                  npmHashbangLF=normalized)
    print(json.dumps(result, indent=2))
    return int(any(any(result[key].values()) for key in ["consumer", "world"]))

if __name__ == "__main__":
    raise SystemExit(run())
