"""Check the hosted defense patch in a temporary tree. No server launch or JAR writes."""
import argparse
from hashlib import sha256
import os
from pathlib import Path
import re
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
BASE = "ae0969bb04082be5d93aa1311ba5584f75f37dfe"
REL = "numen/common/src/main/java/com/dwinovo/numen/task/combat"
ATTACK = "AttackCompanionTask"
PKG = "com.dwinovo.numen.hosted.task.combat."
CONTENT = "numen_hosted-1.21.1-0.1.5-hosted.2-craftclose1-guiclick2.jar"
API = "numen_hosted_api-1.21.1-0.1.5-hosted.2-interact1.jar"


def disassemble(jdk, path, name):
    # Compilation after package relocation changes constant IDs, switch-map names
    # and ldc widths. Compare instructions and member signatures after normalization.
    # Keep localized string constants byte-for-byte even on a Windows console.
    raw = subprocess.check_output([jdk / "javap", "-c", "-p", "-classpath", path, PKG + name]).decode("latin-1")
    raw = re.sub(r"(?m)^\s+\d+:\s*", "", raw)
    raw = re.sub(r"#\d+", "#", raw)
    raw = re.sub(r"(?m)^(if\S+|goto)\s+\d+", r"\1", raw)
    return raw.replace("$numen$hosted$", "$numen$").replace("ldc_w", "ldc").split()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--upstream", type=Path, required=True, help="Local Numen clone including " + BASE)
    cli.add_argument("--java-home", type=Path, required=True)
    cli.add_argument("--server", type=Path, required=True, help="Read-only hosted libraries and plugin files")
    opts = cli.parse_args()
    server, jdk = opts.server.resolve(), opts.java_home.resolve() / "bin"
    content, api = [server / "plugins" / name for name in (CONTENT, API)]
    if (sha256(content.read_bytes()).hexdigest() != "562e8cd5ede0dc090f1abbd825908157e30d1aed3e60797b7c004da4cc15d374"
            or sha256(api.read_bytes()).hexdigest() != "6cbe69bf48ef9f0e4fed277c7cd8f282ef9565126b7a46a8c914edbc27023cf1"):
        raise ValueError("Different hosted runtime: recheck the baseline before testing")
    libs = [content, api, server / "versions/1.21.1/paper-1.21.1.jar", *sorted((server / "libraries").rglob("*.jar"))]
    with tempfile.TemporaryDirectory(prefix="hosted-defense-") as tmp:
        root = Path(tmp)
        combat = root / REL
        combat.mkdir(parents=True)
        source = combat / (ATTACK + ".java")
        source.write_bytes(subprocess.check_output(
            ["git", "-C", opts.upstream, "show", f"{BASE}:{REL}/{source.name}"]))

        def compile_sources(dest, paths):
            dest.mkdir()
            args = ["-encoding", "UTF-8", "--release", "21", "-proc:none", "-implicit:none",
                    "-cp", os.pathsep.join(lib.as_posix() for lib in libs), "-d", dest.as_posix()]
            for path in paths:
                java = path.read_text("utf-8").replace("com.dwinovo.numen.", "com.dwinovo.numen.hosted.")
                # The hosted interact1 API already takes the selected victim. The
                # checked-in upstream source predates that ABI. Verify parity below.
                if path == source:
                    if java.count("player.mouse().attack()") != 1:
                        raise ValueError("Unexpected attack source")
                    java = java.replace("player.mouse().attack()", "player.mouse().attack(victim)")
                    java = java.replace("numen.work.", "numen_hosted.work.").replace("numen.inv.", "numen_hosted.inv.")
                copied = dest / path.name
                copied.write_text(java, encoding="utf-8")
                args.append(copied.as_posix())
            options = dest / "javac.args"
            options.write_text("\n".join(f'"{arg}"' for arg in args), encoding="utf-8")
            subprocess.run([jdk / "javac", "@" + str(options)], check=True)

        before, after = root / "before", root / "after"
        compile_sources(before, [source])
        for name in (ATTACK, ATTACK + "$1"):
            if disassemble(jdk, content, name) != disassemble(jdk, before, name):
                raise ValueError("Baseline differs from the hosted implementation: " + name)
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--no-index",
                        HERE / "defense-replan.patch"], cwd=root, check=True)
        patched = source.read_text("utf-8")
        start = patched.index("    private boolean deferDefenseSearch() {")
        decision = patched[start:patched.index("\n    }", start) + 6]
        fixture = root / "DefenseReplanTest.java"
        fixture.write_text((HERE / fixture.name).read_text("utf-8").replace("// INSERT_NATIVE_DECISION", decision),
                           encoding="utf-8")
        compile_sources(after, [source, combat / "DefenseReplan.java", fixture])
        subprocess.run([jdk / "java", "-cp", after, PKG + "DefenseReplanTest"], check=True)


if __name__ == "__main__":
    main()
