"""Verify an exported .mrpack. Pass --fetch NEW_DIRECTORY to replay the client file downloads."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
from urllib.parse import unquote, urlsplit
import zipfile

from pack import PUBLIC, build, servers, HELPER, HELPER_PATH, MODEL_HASH, MODEL_PATH, CREDIT, CREDIT_PATH

PIN = "46065a732074ab941b5d2fa78e150e70fb54e0de93eb944b525e9c8985906f62"


def check(ok, message):
    if not ok:
        raise ValueError(message)


def verify(path, target=None):
    payload = path.read_bytes()
    check(hashlib.sha256(payload).hexdigest() == PIN and payload == build(), "unrecognized pack")
    with zipfile.ZipFile(path) as archive:
        check(archive.namelist() == ["modrinth.index.json", "overrides/servers.dat",
                                      HELPER_PATH,MODEL_PATH,CREDIT_PATH], "unexpected file")
        check(archive.read(HELPER_PATH)==HELPER.read_bytes(),"wrong helper")
        check(hashlib.sha256(archive.read(MODEL_PATH)).hexdigest()==MODEL_HASH,"wrong optional model")
        check(archive.read(CREDIT_PATH)==CREDIT,"missing attribution")
        check(archive.read("overrides/servers.dat") == servers(), "modified server list")
        index = json.loads(archive.read("modrinth.index.json"))
    check(index["versionId"]=="1.1.0" and index["game"] == "minecraft" and index["formatVersion"] == 1, "wrong modpack format")
    check(index["dependencies"] == {"minecraft":"26.3", "fabric-loader":"0.20.1"}, "wrong versions")
    files = index["files"]
    check(len(files) == len({f["path"].lower() for f in files}) == 5, "expected five distinct mods")
    for entry in files:
        name = Path(entry["path"]).name
        check(entry["path"] == "mods/" + name and name.endswith(".jar"), "wrong path")
        check(entry["env"] == {"client":"required", "server":"unsupported"}, "unexpected environment")
        url, = entry["downloads"]
        u = urlsplit(url)
        check(u.scheme == "https" and u.netloc in ("cdn.modrinth.com", "github.com")
              and unquote(u.path.rsplit("/", 1)[-1]) == name, "unexpected source")
    print("PASS pinned client archive, five mod URLs, local helper, original CC0 file, one server", flush=True)
    if target is None:
        return
    target.mkdir()

    def fetch(entry):
        name = Path(entry["path"]).name
        out = target / name
        subprocess.run(["curl", "--proto", "=https", "--proto-redir", "=https", "-fsSL",
                        "--connect-timeout", "12", "--max-time", "120", "--retry", "2",
                        "--max-filesize", str(entry["fileSize"]), "-o", str(out),
                        entry["downloads"][0]], check=True)
        raw = out.read_bytes()
        check(len(raw) == entry["fileSize"] and entry["hashes"] == {
            algorithm:hashlib.new(algorithm, raw).hexdigest() for algorithm in ("sha1", "sha512")
        }, "size or digest mismatch: " + name)
        with zipfile.ZipFile(out) as mod:
            check(mod.testzip() is None, "invalid jar: " + name)
            return json.loads(mod.read("fabric.mod.json"))["id"]

    with ThreadPoolExecutor(max_workers=3) as pool:
        ids = set(pool.map(fetch, files))
    check(ids == {"fabric-api", "controlify", "yet_another_config_lib_v3", "voicechat", "yes_steve_model"},
          "unexpected mod identifiers")
    print("PASS five verified downloads", sum(row["fileSize"] for row in files), "bytes")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive", nargs="?", default=PUBLIC, type=Path)
    cli.add_argument("--fetch", type=Path)
    args = cli.parse_args()
    verify(args.archive, args.fetch)
