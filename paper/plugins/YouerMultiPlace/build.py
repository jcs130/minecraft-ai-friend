"""Build the standalone Youer fix, run its isolated snapshot tests and optionally build a lab-only probe."""
from argparse import ArgumentParser
from hashlib import sha256
import os
from pathlib import Path
from shutil import copyfile
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
EXPECTED = "9239079b9c9b60500c4471406817b0f3b17a052e7223d6018197a78a91c151e2"
MOD = "qiandeng-multiplace-0.1.1.jar"


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--libraries", type=Path, required=True, help="Youer libraries directory")
    parser.add_argument("--out", type=Path, required=True, help="Local output directory outside live mods/plugins")
    parser.add_argument("--jdk-bin", type=Path, help="JDK 21 bin directory, default PATH")
    parser.add_argument("--lab", action="store_true", help="Also build the separate test-only Bukkit observer")
    options = parser.parse_args()
    libraries = options.libraries.resolve()
    core = libraries / "net/neoforged/neoforge/21.1.268/neoforge-21.1.268-universal.jar"
    if digest(core) != EXPECTED:
        raise SystemExit("This Mixin is verified only against the documented Youer 21.1.268 binary.")
    deps = [
        core,
        libraries / "com/mohistmc/fancymodloader/loader/4.0.45/loader-4.0.45.jar",
        libraries / "net/fabricmc/sponge-mixin/0.16.4+mixin.0.8.7/sponge-mixin-0.16.4+mixin.0.8.7.jar",
    ]
    for dep in ("net/neoforged/bus", "net/neoforged/mergetool", "net/kyori", "com/google/guava", "net/md-5"):
        deps.extend(sorted((libraries / dep).rglob("*.jar")))
    out = options.out.resolve()
    out.mkdir(parents=True, exist_ok=True)

    def run(tool, *args):
        binary = options.jdk_bin / tool if options.jdk_bin else tool
        subprocess.run([str(binary), *map(str, args)], check=True)

    def compile_java(src, classes, deps):
        classes.mkdir()
        run("javac", "-proc:none", "-encoding", "UTF-8", "--release", "21",
            "-cp", os.pathsep.join(map(str, deps)), "-d", classes, *sorted(src.rglob("*.java")))

    def archive(tmp, name, src, resources):
        classes, meta = tmp / (name + "-classes"), tmp / (name + "-meta")
        compile_java(src, classes, deps)
        for path in resources.rglob("*"):
            if path.is_file():
                dest = meta / path.relative_to(resources)
                dest.parent.mkdir(parents=True, exist_ok=True)
                # Match the tested Windows archive independent of checkout newline settings.
                separator = "\n" if path.suffix == ".json" else "\r\n"
                text = separator.join(path.read_text(encoding="utf-8").splitlines()) + "\r\n"
                dest.write_bytes(text.encode("utf-8"))
        run("jar", "--create", "--date=2026-12-14T00:00:00Z", "--file", tmp / name,
            "-C", classes, ".", "-C", meta, ".")
        print(name, digest(tmp / name), flush=True)

    with TemporaryDirectory(prefix="youer-multiplace-") as build:
        tmp = Path(build)
        archive(tmp, MOD, ROOT / "src", ROOT / "resources")
        unit = tmp / "unit"
        for path in (ROOT / "test/unit").rglob("*"):
            if path.is_file():
                dest = unit / path.relative_to(ROOT / "test/unit")
                dest.parent.mkdir(parents=True, exist_ok=True)
                copyfile(path, dest.with_suffix("") if path.suffix == ".fixture" else dest)
        compile_java(unit, tmp / "checks", [tmp / MOD])
        run("java", "-cp", os.pathsep.join(map(str, (tmp / "checks", tmp / MOD))), "PlacementTest")
        copyfile(tmp / MOD, out / MOD)
        if options.lab:
            lab = ROOT / "test/lab"
            probe = "MultiPlaceProbe-v2.jar"
            archive(tmp, probe, lab, lab / "resources")
            copyfile(tmp / probe, out / probe)


if __name__ == "__main__":
    main()
