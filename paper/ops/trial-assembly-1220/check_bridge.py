"""Reproduce and verify the optional live-bridge variant in an empty, isolated directory."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE.parent / "companion-visibility-1220"))
from stage import check, compile_classes, patch

REL = Path("paper/integrations/touhou-maids/hybrid-src/local/tlmcompat/hybrid")
REVISION = "c8abc8abb"
BASE = "0bc5c236e02f095c012eef5e2575b58b5fcc9ac95fa36e324e3c62ad516cbb72"
PAIR = ("NativeMaidOwnerTravel.java", "NativeMaidSpeech.java")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("bridge", "jdk", "classpath", "out"):
        parser.add_argument("--" + key, required=True, type=Path)
    args = parser.parse_args()
    jar = args.bridge.resolve()
    check(sha256(jar.read_bytes()).hexdigest() == BASE, "Expected per-body guard candidate. Rebase first.")
    cp = str(jar) + os.pathsep + args.classpath.read_text("utf-8-sig").strip()
    jdk, out = args.jdk.resolve(), args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    before, after = out / "baseline", out / "sources"
    before.mkdir()
    after.mkdir()
    for name in PAIR:
        raw = subprocess.check_output(["git", "show", REVISION + ":" + (REL / name).as_posix()], cwd=ROOT)
        (before / name).write_bytes(raw.replace(b"\r\n", b"\n"))
    patch(before, HERE / "restore.diff")
    reference = compile_classes(jdk, cp, out / "reference", sorted(before.glob("*.java")))
    with zipfile.ZipFile(jar) as old:
        check(len(reference) == 7 and all(old.read(k) == data for k, data in reference.items()),
              "The reference classes do not match the pinned bridge")
        for name in PAIR + ("TrialWarning.java", "TrialCompanionPreview.java"):
            (after / name).write_bytes((ROOT / REL / name).read_bytes().replace(b"\r\n", b"\n"))
        patch(after, HERE / "compat.diff")
        candidate = compile_classes(jdk, cp, out / "candidate", sorted(after.glob("*.java")))
        prefix = "local/tlmcompat/hybrid/"
        added = candidate.keys() - reference.keys()
        check(added == {prefix + "TrialWarning.class", prefix + "TrialCompanionPreview.class"}
              and not added.intersection(old.namelist()), "Unexpected helper class")
        changed = {k for k, data in reference.items() if candidate[k] != data}
        check(changed == {prefix + name + ".class" for name in
                          ("NativeMaidOwnerTravel", "NativeMaidSpeech", "NativeMaidSpeech$Job")},
              "Unexpected changes to the bridge")
        proof = {"base": BASE, "matched": len(reference), "classSha256": {
            k: sha256(candidate[k]).hexdigest() for k in sorted(changed | added)}}
        (out / "proof.json").write_text(json.dumps(proof, indent=2), encoding="utf8")
        print("Reference classes matched:", len(reference), "changed:", len(changed), "added:", len(added))


if __name__ == "__main__":
    main()
