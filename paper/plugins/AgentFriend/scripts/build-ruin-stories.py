"""Build an isolated, pinned AgentFriend overlay and run offline regressions."""
import argparse
import hashlib
import json
import os
import subprocess
import zipfile
from pathlib import Path

BASE = "b2660ef7864958ba4a14bc37b794e5bc7e439075129d1f4ee14b85e73bd48d0f"
VERSION = "0.4.100-ruin-stories"
PKG = "org/afuhome/agentfriend/"
CLASSES = ("AgentFriendPlugin BlockAccessPolicy EncounterProtection SiteDungeonManager "
           "DungeonAdvice AgentCliCatalog RuinAdventure RuinStory CompanionTrial TrialRescueManager "
           "DungeonManager SkillAssessments StarterHouseInspection ShelterReview ShelterViews ShelterVisionModel CompanionTravelAccess ResidentCli").split()
TESTS = ("RuinAdventureTest CompanionTrialTest DungeonAdviceTest DungeonArrivalTest DungeonExitAdviceTest "
         "DungeonLifecycleTest DungeonMoveGeometryTest BeaconExpeditionTest EchoCitadelTest "
         "TrialGuideTest TrialChallengeTest TrialRewardPolicyTest SiteDungeonRosterTest "
         "NativeCliCatalogTest ShelterReviewTest ShelterViewsTest").split()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def build():
    parser = argparse.ArgumentParser(description=__doc__)
    for opt in ("jdk", "server", "base-jar", "output"):
        parser.add_argument("--" + opt, required=True, type=Path)
    args = parser.parse_args()
    base = args.base_jar.resolve()
    root = Path(__file__).resolve().parents[1]
    out = args.output.resolve()
    srv = args.server.resolve()
    if sha(base.read_bytes()) != BASE or out.is_relative_to(srv) or out.is_relative_to(base.parent / "plugins"):
        raise ValueError("Expected reviewed .99 base and separate empty staging directory")
    out.mkdir(parents=True, exist_ok=False)
    classes, tests = out / "classes", out / "tests"
    classes.mkdir()
    tests.mkdir()
    libs = sorted((srv / "libraries").rglob("*.jar"))
    libs += sorted(p for p in (srv / "plugins").glob("*.jar") if not p.name.lower().startswith("agentfriend"))
    if not libs:
        raise ValueError("Use a matching 1.21.1 dependency tree")
    cp = os.pathsep.join(p.as_posix() for p in [base, *libs])

    def run(exe, name, options):
        path = out / (name + ".args")
        path.write_text("\n".join('"'+str(v).replace("\\", "/")+'"' for v in options), encoding="utf-8")
        binary = args.jdk / "bin" / (exe + (".exe" if os.name == "nt" else ""))
        subprocess.run([binary, "@"+str(path)], check=True, cwd=root)

    opts = ["-proc:none", "-implicit:none", "--release", "21", "-encoding", "UTF-8"]
    src = [root / "src" / PKG / (c+".java") for c in CLASSES]
    run("javac", "build", [*opts, "-cp", cp, "-d", classes, *src])
    patch = {p.relative_to(classes).as_posix(): p.read_bytes() for p in classes.rglob("*.class")}
    if any(PKG+c+".class" not in patch for c in CLASSES):
        raise ValueError("Incomplete compile")
    jar = out / ("AgentFriend-"+VERSION+".jar")
    with zipfile.ZipFile(base) as old, zipfile.ZipFile(jar, "x", compression=8) as new:
        if len(set(old.namelist())) != len(old.namelist()) or any(
                n.startswith("META-INF/") and n.endswith((".SF",".DSA",".RSA")) for n in old.namelist()):
            raise ValueError("Signed or duplicate base entries")
        for name in sorted(set(old.namelist()) | set(patch)):
            if name.startswith(PKG) and name.endswith(".class") and name[len(PKG):-6].split("$")[0] in CLASSES and name not in patch:
                raise ValueError("Unexpected old class "+name)
            raw = patch[name] if name in patch else old.read(name)
            if name == "plugin.yml":
                if raw.count(b"0.4.99-shelter") != 1:
                    raise ValueError("Wrong plugin version")
                raw = raw.replace(b"0.4.99-shelter", VERSION.encode())
            new.writestr(zipfile.ZipInfo(name), raw, compress_type=8)
    cp = os.pathsep.join([jar.as_posix(), *[v.as_posix() for v in libs]])
    run("javac", "test-build", [*opts, "-cp", cp, "-d", tests,
                                root.parents[1]/"integrations/vortex-rpg/src/org/qiandengji/vortex/SkillTransition.java",
                                *(root/"tests"/PKG/(t+".java") for t in TESTS)])
    for test in TESTS:
        run("java", test, ["-ea", "-Dfile.encoding=UTF-8", "-cp", tests.as_posix()+os.pathsep+cp,
                           PKG.replace("/", ".")+test])
    manifest = {"base": BASE, "version": VERSION, "sha256": sha(jar.read_bytes()),
                "sources": {p.name: sha(p.read_bytes()) for p in src}, "tests": TESTS}
    (out/"manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf8")
    print(jar.name, manifest["sha256"])


if __name__ == "__main__":
    build()
