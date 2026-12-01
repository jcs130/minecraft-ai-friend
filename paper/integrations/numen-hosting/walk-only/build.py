"""Build the source-scoped walking overlay against the verified Hosted release."""
import argparse
from copy import copy
import hashlib
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

HOSTED = "numen_hosted-1.21.1-0.1.5-hosted.2-880cd67f7836.jar"
API = "numen_hosted_api-1.21.1-0.1.5-hosted.2-8e13a2d3174c.jar"
DIGESTS = {
    HOSTED: "be85eb1a78b252a524dc9a2724d6d2b8a0d65d2e508190d6df934c89e5fcfb2c",
    API: ("a963a35a17bced4882f52709101eb38c"
          "8aad4ae3c545f2fc6d0d31e8144c9017"),
}
FILES = (
    "task/move/MoveToTaskRecord",
    "task/move/MoveToCompanionTask",
    "tools/work/MoveApi",
)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(source, server, javac, output):
    java = source / "numen/common/src/main/java/com/dwinovo/numen"
    plugins = server / "plugins"
    for name, expected in DIGESTS.items():
        if sha(plugins / name) != expected:
            raise ValueError(f"Unexpected input SHA256 for {name}")
    inputs = [plugins / HOSTED, plugins / API, server / "versions/1.21.1/paper-1.21.1.jar",
              *sorted((server / "libraries").rglob("*.jar"))]
    with TemporaryDirectory(prefix="qd-hosted-walk-") as build_dir:
        work = Path(build_dir)
        classes = work / "classes"
        classes.mkdir()
        sources = []
        for part in FILES:
            before = (java / f"{part}.java").read_text(encoding="utf-8")
            changed = (before.replace("com.dwinovo.numen.", "com.dwinovo.numen.hosted.")
                       .replace("numen.move.", "numen_hosted.move."))
            path = work / f"{part}.java"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(changed, encoding="utf-8")
            sources.append(path)
        args = work / "javac.txt"
        switches = ["-encoding", "UTF-8", "--release", "21", "-proc:none",
                    "-cp", ";".join(path.as_posix() for path in inputs), "-d", classes.as_posix(),
                    *(path.as_posix() for path in sources)]
        args.write_text("\n".join(f'"{value}"' for value in switches), encoding="utf-8")
        subprocess.run([str(javac), f"@{args}"], check=True)
        changed_classes = {
            f"com/dwinovo/numen/hosted/{part}.class":
            (classes / f"com/dwinovo/numen/hosted/{part}.class").read_bytes()
            for part in (*FILES, "task/move/MoveToCompanionTask$1")
        }
        with ZipFile(plugins / HOSTED) as incoming:
            descriptor = incoming.read("paper-plugin.yml")
            if b"0.1.5-hosted.2" not in descriptor or not changed_classes.keys() <= set(incoming.namelist()):
                raise ValueError("Unexpected Hosted release layout")
            changed_classes["paper-plugin.yml"] = descriptor.replace(
                b"0.1.5-hosted.2", b"0.1.5-hosted.2-walk-only", 1)
            with ZipFile(output, mode="x") as outgoing:
                for entry in incoming.infolist():
                    data = changed_classes.get(entry.filename)
                    outgoing.writestr(copy(entry), incoming.read(entry) if data is None else data)
            with ZipFile(output) as packed:
                changed_names = {entry.filename for entry in incoming.infolist()
                                 if incoming.read(entry) != packed.read(entry.filename)}
                if packed.testzip() is not None or changed_names != set(changed_classes):
                    raise ValueError("Overlay contains unexpected changes")
    print(f"{output} {sha(output)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("server", type=Path)
    parser.add_argument("javac", type=Path)
    parser.add_argument("output", type=Path)
    options = parser.parse_args()
    build(*(value.resolve() for value in vars(options).values()))
