"""CraftEngine 26.11 on isolated Paper #277. Never run against a configured server."""
from pathlib import Path
import argparse
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "society/it"), str(Path(__file__).resolve().parent)]
import build
import render_lab as g
import village as t
import preview
from village import yard

NAME = "craft-engine-paper-plugin-26.11.jar"
URL = "https://cdn.modrinth.com/data/tRX6FMfQ/versions/L1AtPEWP/" + NAME
SHA = "db19ed94236963fb367c2d134a6d5538af2426943e3c3b54cfbebc7caa0d76c5"
SHA512 = "df354eaaf44349307ea4209c3bff71cc871ed483743a0130663efc1ed8dc16bb8df573d8ebf95315a76ea10d83041ab635fdfdf35e625f86abaab35e4fc38ac4"
IDS = ["qideng_sky:" + key for _, key, *_ in preview.ICONS]


def output(*words):
    print(*words, flush=True)


@contextmanager
def local_file():
    """Serve only previously validated bytes in memory. No path translation or directory listing."""
    replies = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            data = self.server.bundle
            if self.client_address[0] != "127.0.0.1" or self.path != "/local.zip" or not data:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            replies.append(len(data))

        def log_message(self, *args):
            pass

        def setup(self):
            self.request.settimeout(8)
            super().setup()

    with HTTPServer(("127.0.0.1", 0), Handler) as http:
        http.bundle = None
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            yield http, replies
        finally:
            http.shutdown()
            thread.join(12)
            assert not thread.is_alive()


def configure(home, jar, port, fallback):
    host = home / "plugins/CraftEngine"
    (host / "resources").mkdir(parents=True)
    shutil.copy2(jar, home / "plugins")
    with zipfile.ZipFile(jar) as z:
        raw = z.read("config.yml").decode().replace("\r", "")
    with socket.socket() as test:
        test.bind(("127.0.0.1", 0))
        standby = test.getsockname()[1]
    opts = raw[:raw.index("        - type: upload")] + f"""
  packs:
    default:
      default: true
      dependencies: []
      conflicts: []
      type: external
      url: "http://127.0.0.1:{port}/local.zip"
  presets:
    default: [default]
  self-host:
    ip: "127.0.0.1"
    port: "{standby}"
""" + raw[raw.index('    protocol: "http"'):]
    for key in ["metrics", "update-checker", "send-on-join", "kick-if-declined", "override-uniform-font",
                "remove-tinted-leaves-particle", "inject-packetevents", "hook-axiompaper", "method-5"]:
        assert key + ": true" in opts, key
        opts = opts.replace(key + ": true", key + ": false")
    assert all("type: " + s not in opts for s in ("self", "upload", "send_pack"))
    (host / "config.yml").write_text(opts, "utf8")
    project = preview.project(preview.SOURCE, True, fallback)
    (host / "resources/qideng_sky.zip").write_bytes(preview.archive(project))
    return host / "generated/resource_pack.zip", project


def bindings(lab, udp):
    cmd = (f"Get-NetTCPConnection -OwningProcess {lab.proc.pid} -State Listen"
           "|Select-Object LocalAddress,LocalPort|ConvertTo-Json -Compress")
    net = json.loads(subprocess.check_output(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd],
                                             creationflags=subprocess.CREATE_NO_WINDOW))
    output("Paper bindings", net)
    assert (net if isinstance(net, list) else [net]) == [dict(LocalAddress="127.0.0.1", LocalPort=lab.port)]
    yard.base.voice.check_udp(lab.proc.pid, udp)


@contextmanager
def safe_env(home):
    saved = dict(os.environ)
    try:
        keep = {"HOME", "USERPROFILE", "PATH", "SYSTEMROOT", "WINDIR", "OS", "JAVA_HOME", "PROCESSOR_ARCHITECTURE",
                "SYSTEMDRIVE", "NUMBER_OF_PROCESSORS", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES",
                "COMSPEC", "PATHEXT", "PROGRAMDATA", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "PYTHONUTF8"}
        for key in list(os.environ):
            if key.upper() not in keep:
                os.environ.pop(key, None)
        for key in ["HOME", "USERPROFILE", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA"]:
            os.environ[key] = str(home)
        yield
    finally:
        os.environ.clear()
        os.environ.update(saved)


def generate(lab, out, project):
    lab.send("ce reload pack")
    until = time.monotonic() + 70
    while time.monotonic() < until:
        time.sleep(1)
        if out.exists() and zipfile.is_zipfile(out):
            break
        log = (lab.home / "logs/latest.log").read_text("utf8", errors="replace")
        if any(p in log for p in ["Disabling CraftEngine", "Error occurred while enabling CraftEngine",
                                  "Could not load plugin"]):
            raise AssertionError("plugin startup failed")
    with zipfile.ZipFile(out) as z:
        assert z.testzip() is None
        want = set()
        if preview.PAPER in project:
            path = preview.PAPER.removeprefix("resourcepack/")
            assert json.loads(z.read(path)) == preview.paper_select()
            want.add(path)
        for _, name, *_ in preview.ICONS:
            route = f"assets/qideng_sky/items/{name}.json"
            model = f"assets/qideng_sky/models/item/sky/{name}.json"
            texture = f"assets/qideng_sky/textures/item/sky/{name}.png"
            want.update([model, texture])
            if preview.PAPER not in project:
                want.add(route)
                dest = json.loads(z.read(route))["model"]
                assert dest["type"].split(":")[-1] == "model" and dest["model"] == f"qideng_sky:item/sky/{name}"
            expected = json.loads(project["resourcepack/" + model])
            expected["textures"]["particle"] = "#0"
            assert json.loads(z.read(model)) == expected
            assert z.read(texture) == project["resourcepack/" + texture]
        files = {p.filename for p in z.infolist() if not p.is_dir()}
        assert files == want | {"pack.mcmeta", "assets/minecraft/sounds/internal/silence.ogg", "assets/minecraft/sounds.json"}, files - want
        output("PASS CE item routes, added particle, unchanged geometry and original textures", len(want))
        return out.read_bytes()


def give(lab):
    for key in IDS:
        lab.send("ce item give QdCity " + key + " 1")
    lab.send("give QdCity minecraft:paper 1")
    time.sleep(1.5)
    lab.send("data get entity QdCity Inventory")
    raw = lab.wait("QdCity has the following|QdCity .*data:", 10)
    assert all(key in raw for key in IDS)
    output("PASS real inventory IDs", IDS)

def graphics(args, lab, tmp, replies):
    def log():
        return (tmp / "client-lab.log").read_text("utf-8", errors="replace")

    def wait(match, delay=20):
        until = time.monotonic() + delay
        while time.monotonic() < until:
            if re.search(match, log()):
                return
            if p.poll() is not None:
                raise RuntimeError(("client closed", p.returncode))
            time.sleep(.25)
        raise TimeoutError(match)

    def scene(name):
        path = tmp / "scene.lab"
        assert not path.exists()
        f = tmp / "scene.tmp"
        f.write_text(name, "ascii")
        f.rename(path)
        wait("QDLAB accepted " + name)
        if name.startswith("shot-"):
            wait("QDLAB recorded " + name)
            assert (tmp / "screenshots" / (name + ".png")).is_file()
            paper = re.findall("QDLAB " + name + r" slot=(\d+) paper=(\S+) count=(\d+) present=(\w+) custom=(\w+)", log())
            assert any(r[1:] == ("plain", "1", "true", "false") for r in paper)
            if args.paper_fallback:
                output(name, paper)
                assert len(paper) == 4 and {r[1] for r in paper} == set(IDS) | {"plain"}
                for _, tag, count, present, custom in paper:
                    assert count == "1" and present == "true"
                    assert custom == str(name == "shot-ceyes" and tag != "plain").lower()
                return
            rows = re.findall("QDLAB " + name + r" slot=(\d+) item=(\S+) count=(\d+) present=(\w+)", log())
            output(name, rows)
            assert len(rows) == 3 and set(r[1] for r in rows) == set(IDS)
            assert all(count == "1" and present == str(name == "shot-ceyes").lower() for _, _, count, present in rows)

    lab.send("weather clear")
    lab.send("time set 2000")
    p = g.start(tmp, args.client_home, lab.port)
    try:
        wait("QDLAB world", 115)
        wait("QDLAB joined")
        time.sleep(3)
        yard.send(lab, "commonscheck", "COMMONS ready=true verified=1 basic=1 unsafe=0")
        assert not replies
        give(lab)
        lab.send("tp QdCity 6.5 71 12.2 180 10")
        lab.wait("Teleported QdCity")
        scene("cedecline")
        lab.send("ce feature send-pack QdCity")
        time.sleep(5)
        assert not replies
        yard.send(lab, "list", "There are 1 of a max", 10)
        scene("shot-ceno")
        scene("ceaccept")
        lab.send("ce feature send-pack QdCity")
        wait("Reloading ResourceManager: .*server", 32)
        time.sleep(9)
        assert len(replies) == 1, replies
        scene("shot-ceyes")
        yard.send(lab, "commonscheck", "COMMONS ready=true verified=1 basic=1 unsafe=0")
        if args.vulkan:
            assert "using graphics backend vulkan" in log().lower()
        output("PASS declined with no fetch or disconnect, accepted once", replies)
    finally:
        code = g.stop(p, tmp)
        output("client", code)
    assert code == 0
    yard.send(lab, "list", "There are 0 of a max", 20)


def main():
    parse = argparse.ArgumentParser(description=__doc__)
    parse.add_argument("--client-home", type=Path, help="Optional clean 26.3 lab client libraries on Windows")
    parse.add_argument("--vulkan", action="store_true")
    parse.add_argument("--paper-fallback", action="store_true")
    parse.add_argument("--cache", type=Path, required=True)
    parse.add_argument("--accept-eula", required=True, action="store_true")
    args = parse.parse_args()
    if os.name != "nt" or not __debug__:
        raise RuntimeError("Use the Windows lab with assertions enabled")
    args.cache = args.cache.resolve()
    jar = build.fetch(args.cache / NAME, URL, SHA)
    assert hashlib.sha512(jar.read_bytes()).hexdigest() == SHA512
    tmp = g.prep(args.client_home, args.cache, None, args.vulkan) if args.client_home else None
    lab, udp = t.prepare(args, wardrobe=True)
    try:
        with local_file() as (http, replies), safe_env(lab.home):
            out, project = configure(lab.home, jar, http.server_port, args.paper_fallback)
            with lab.run():
                bindings(lab, udp)
                time.sleep(4)
                http.bundle = generate(lab, out, project)
                if tmp:
                    graphics(args, lab, tmp, replies)
                else:
                    p, view = t.enter(lab)
                    give(lab)
                    assert view.packs.empty() and not replies
                    yard.detach(lab, p)
                bindings(lab, udp)
                yard.send(lab, "save-all flush", "Saved the game", 40)
        t.clean(lab)
        output("PASS", lab.home.name, tmp.name if tmp else "no GPU")
    finally:
        yard.base.assert_clean(lab)


if __name__ == "__main__":
    main()
