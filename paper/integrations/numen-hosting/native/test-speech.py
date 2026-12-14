"""Run the hosted outbox and durable receipt checks offline with JDK 21 and Gson."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--upstream", type=Path, required=True, help="Numen git clone containing base.json's commit")
    cli.add_argument("--java-home", type=Path, required=True)
    cli.add_argument("--gson", type=Path, required=True)
    args = cli.parse_args()
    here = Path(__file__).resolve().parent
    jdk = args.java_home.resolve() / "bin"
    gson = str(args.gson.resolve())
    base = json.loads((here / "base.json").read_bytes())
    patch = (here / "upstream.patch").read_bytes()
    if hashlib.sha256(patch).hexdigest() != base["patchSha256"]:
        raise ValueError("Unexpected upstream.patch checksum")
    with tempfile.TemporaryDirectory(prefix="hosted-speech-") as directory:
        root = Path(directory)
        for name in ("HostedSpeech.java", "HostedActionReceipts.java"):
            section, = [s for s in patch.decode().split("diff --git ") if s.partition("\n")[0].endswith("/" + name)]
            header, source = section.split(" @@\n", 1)
            if "new file mode" not in header or not all(line.startswith("+") for line in source.splitlines()):
                raise ValueError("Expected complete patched " + name)
            (root / name).write_bytes("".join(line[1:] for line in source.splitlines(True)).encode())
        for name in ("Atomic.java", "StoreException.java"):
            source = "store/src/main/java/com/dwinovo/numen/api/store/" + name
            (root / name).write_bytes(subprocess.check_output(
                ["git", "-C", args.upstream, "show", base["commit"] + ":" + source]))

        # Replace only the live game boundary. The outbox, voice key, action
        # journal and atomic file writer run directly from their source.
        (root / "MinecraftServer.java").write_text("""package net.minecraft.server;
            public class MinecraftServer {
                private final Thread game = Thread.currentThread();
                public boolean isSameThread() { return Thread.currentThread() == game; }
            }""")
        (root / "ServerLifecycle.java").write_text("""package com.dwinovo.numen.api.platform;
            public class ServerLifecycle { public static void onStopped(Runnable cleanup) {} }""")
        (root / "HostedBodyControls.java").write_text("""package com.dwinovo.numen.api.entity;
            public class HostedBodyControls {
                public static boolean managed(net.minecraft.server.MinecraftServer server,java.util.UUID actor) {
                    return true;
                }
            }""")
        policy = here.parents[1] / "proximity-voice/src/dev/god/godvoice/NpcDialoguePolicy.java"
        subprocess.run([jdk / "javac", "--release", "21", "-proc:none", "-encoding", "UTF-8",
                        "-cp", gson, "-d", root, policy, here / "HostedSpeechReceiptTest.java",
                        *root.glob("*.java")], check=True, cwd=root)
        subprocess.run([jdk / "java", "-cp", os.pathsep.join([str(root), gson]),
                        "dev.god.godvoice.HostedSpeechReceiptTest"], check=True, cwd=root)


if __name__ == "__main__":
    main()
