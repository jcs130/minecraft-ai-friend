"""Reproducible, offline Cortico ABI checks; launching a fresh Paper is separate."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
import tarfile
import tempfile


BASE=Path(__file__).resolve().parent
EXPECTED="97eab301e33aafce3a9e3c94fdda611234bb3de687e9fa3e2503fcb153d5013c"
PROBE_VERSION="0.5.7-rc.160-preview.360.joint.135"
PROBE_SHA256="02cc5ca0b288d87f2567a95f1e35b1c9b9e73af3765f23f4e3f5261caf993823"


def package_files():
    manifest=json.loads((BASE/"package.json").read_text("utf8"))
    files={"package.json":BASE/"package.json"}
    for glob in manifest["files"]:
        found=list(BASE.glob(glob))
        if not found:
            raise ValueError("Package input missing "+glob)
        for f in found:
            if not f.is_file() or f.is_symlink():
                raise ValueError("Expected a regular source file")
            files[f.relative_to(BASE).as_posix()]=f
    prompt=files["world/ENV_PROMPT.md"].read_bytes()
    embedded=json.loads(files["describe.json"].read_bytes())["prompts"][0]["content"].encode("utf8")
    if b"\r" in prompt or prompt!=embedded:
        raise ValueError("Use the Git LF bytes before generating describe.json")
    return files


def check_bundle(bundle):
    expected=package_files()
    with tarfile.open(bundle) as tf:
        for member in tf:
            name=PurePosixPath(member.name).relative_to("package").as_posix()
            path=expected.pop(name,None)
            if not member.isfile() or not path or member.size!=path.stat().st_size:
                raise ValueError("Unexpected or altered package member")
            if path.read_bytes()!=tf.extractfile(member).read():
                raise ValueError("Packed sources do not match checkout")
    if expected:
        raise ValueError("Package files missing")
    print("PASS offline package matches the entire source allowlist")


def prepare(stage,tarball,framework,probe=False):
    with tarball.open("rb") as f:
        if hashlib.sha256(f.read()).hexdigest()!=(PROBE_SHA256 if probe else EXPECTED):
            raise ValueError("Unexpected SDK archive for "+(PROBE_VERSION if probe else "preview.359"))
    target=stage/"node_modules/agent-mc-world"
    with tarfile.open(tarball) as tf:
        for entry in tf:
            if not entry.isfile():
                continue
            p=PurePosixPath(entry.name).relative_to("package")
            if p.as_posix() not in ("package.json","LICENSE") and not p.as_posix().startswith(("dist/runtime/src/client/","dist/types/")):
                continue
            dest=(target/p).resolve()
            if not dest.is_relative_to(target.resolve()):
                raise ValueError("not inside dependency root")
            dest.parent.mkdir(parents=True,exist_ok=True)
            with dest.open("xb") as out:
                shutil.copyfileobj(tf.extractfile(entry),out)
    for source in [*package_files().values(),BASE/"it/world_check.ts"]:
        dest=stage/source.relative_to(BASE)
        dest.parent.mkdir(exist_ok=True,parents=True)
        shutil.copy2(source,dest)
    # Never relax the published peer dependency. Only adjust the disposable test package.
    manifest=stage/"package.json"
    pkg=json.loads(manifest.read_text("utf8"))
    if probe:
        pkg["peerDependencies"]["agent-mc-world"]=PROBE_VERSION
        pkg["version"]+="-probe."+PROBE_VERSION.rsplit(".",1)[1]
        manifest.write_text(json.dumps(pkg,ensure_ascii=False,indent=2)+"\n","utf8")
        print("Testing an unpublished adapter against "+PROBE_VERSION,flush=True)
    installed=json.loads((target/"package.json").read_text("utf8"))
    if installed["name"]!="agent-mc-world" or installed["version"]!=pkg["peerDependencies"]["agent-mc-world"]:
        raise ValueError("The SDK name or version does not match the staged adapter")
    (stage/"tsconfig.json").write_text(json.dumps({
        "extends":(framework/"tsconfig.json").as_posix(),
        "compilerOptions":{"paths":{"cortico/*":[(framework/"src/*").as_posix()]},
          "typeRoots":[(framework/"node_modules/@types").as_posix()],"noEmit":True,"strict":True},
        "include":["world/**/*.ts","it/*.ts"]
    }),"utf8")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--framework",required=True,type=Path,help="Cortico 0.2.21 development root with its installed dependencies")
    parser.add_argument("--bundle",type=Path,help="Also verify every byte in the local npm pack output")
    parser.add_argument("--sdk",required=True,type=Path)
    parser.add_argument("--node",type=Path,default=shutil.which("node"))
    parser.add_argument("--cache",type=Path,default=BASE.parent/".lab")
    parser.add_argument("--accept-eula",action="store_true",help="Run the optional disposable Paper lab. I agree to https://aka.ms/MinecraftEULA")
    parser.add_argument("--social",action="store_true",help="Use the public square and an ordinary peer for the optional Paper fixture")
    parser.add_argument("--probe-sdk",action="store_true",
                        help="Test the pinned main SDK in a disposable prerelease adapter only")
    args=parser.parse_args()
    if args.probe_sdk and args.bundle:
        parser.error("--probe-sdk cannot certify a release bundle")
    if args.social and not args.accept_eula:
        parser.error("--social needs a disposable test world")
    if not __debug__ or not args.node:
        parser.error("ordinary Python mode and Node are required")
    if args.bundle:
        check_bundle(args.bundle)
    root=args.framework.resolve(strict=True)
    node=args.node.resolve(strict=True)
    with tempfile.TemporaryDirectory() as tmp:
        stage=Path(tmp)
        prepare(stage,args.sdk,root,args.probe_sdk)
        subprocess.run([node,root/"node_modules/typescript/bin/tsc","-p",stage/"tsconfig.json"],cwd=stage,check=True)
        subprocess.run([node,"--import","tsx","scripts/extension-check.ts",stage],cwd=root,check=True)
        subprocess.run([node,"--import",(root/"node_modules/tsx/dist/loader.mjs").as_uri(),
                        "--import",(root/"src/extensions/runtime.ts").as_uri(),
                        stage/"it/world_check.ts"],cwd=stage,check=True)
        if args.accept_eula:
            env=dict(os.environ,QIDENG_TS_LAUNCH=str(stage),QIDENG_FRAMEWORK=str(root),QIDENG_NODE=str(node))
            subprocess.run([sys.executable,"-B","-u",BASE/"it/cortico.py","--accept-eula","--cache",args.cache.resolve(),
                            *(["--social"] if args.social else [])],
                           check=True,env=env,cwd=BASE.parent)


if __name__=="__main__":
    main()
