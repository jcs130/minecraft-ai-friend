"""Run the daily director fixture against a built society jar and disposable SQLite."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=HERE.parents[1] / ".lab")
    parser.add_argument("--plugin", type=Path, default=HERE.parent / "build/qideng-society.jar")
    args = parser.parse_args()
    jdk = Path(os.environ["JAVA_HOME"]) / "bin" if "JAVA_HOME" in os.environ else Path()
    deps = [args.plugin.resolve(strict=True)]
    for pattern in ("gson-*.jar", "slf4j-api-*.jar", "sqlite-jdbc-*.jar"):
        matches = list((args.cache / "libraries").rglob(pattern))
        if len(matches) != 1:
            parser.error(f"Expected one {pattern} in {args.cache}/libraries, got {matches}")
        deps.append(matches[0])
    with tempfile.TemporaryDirectory(prefix="qideng-director-") as tmp:
        cp = os.pathsep.join([tmp, *map(str, deps)])
        subprocess.run([jdk / "javac", "--release", "25", "-proc:none", "-encoding", "UTF-8",
                        "-cp", cp, "-d", tmp, HERE / "DirectorCheck.java"], check=True)
        subprocess.run([jdk / "java", "-ea", "-cp", cp,
                        "city.qideng.society.DirectorCheck", tmp], check=True)


if __name__ == "__main__":
    main()
