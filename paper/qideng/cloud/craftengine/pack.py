"""Build the optional Java 26.3 client pack. No server, CE runtime or remote host required.

From paper/qideng after build.py pilot-check:
    python -B cloud/craftengine/pack.py --list
    python -B cloud/craftengine/pack.py --check
"""

import argparse
from hashlib import md5, sha1, sha256
from io import BytesIO
import json
from pathlib import Path
import struct
import sys
from uuid import UUID
from zipfile import BadZipFile, ZipFile

import preview

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "integrations/qiandeng-hud-pilot"))
from pack26 import FRAMES, STRIPS, TEXTURES, encoded


OUTPUT = preview.SOURCE.with_name("qideng-sky-26.3.zip")
VFX = "qiandeng"
ICONS = preview.NS
ROUTES = {f"{VFX}:vfx/{name}": f"{VFX}:vfx/{name}" for name in FRAMES.values()}
ROUTES.update({f"{ICONS}:{name}": f"{ICONS}:item/sky/{name}" for _, name, *_ in preview.ICONS})
SPRITES = {f"{VFX}:item/vfx/{name}" for name in TEXTURES}
SPRITES.update(f"{ICONS}:item/sky/{name}" for _, name, *_ in preview.ICONS)


def path(kind, key, suffix=".json"):
    namespace, name = key.split(":")
    return f"assets/{namespace}/{kind}/{name}{suffix}"


def route(model):
    return {"model": {"type": "minecraft:model", "model": model}}


def manifest():
    files = {"pack.mcmeta"}
    for key, model in ROUTES.items():
        files.add(path("items", key))
        files.add(path("models", model))
    for key in SPRITES:
        files.add(path("textures", key, ".png"))
    for name in STRIPS:
        files.add(path("textures", f"{VFX}:item/vfx/{name}", ".png.mcmeta"))
    return files


def validate(files):
    if set(files) != manifest() or len(files) != 117 or len(ROUTES) != 37:
        raise ValueError("unexpected paths or incomplete model manifest")
    used = set()
    for item, model in ROUTES.items():
        if json.loads(files[path("items", item)]) != route(model):
            raise ValueError(f"invalid item model route {item}")
        obj = json.loads(files[path("models", model)])
        keys = {"textures", "elements"}
        if model.startswith(ICONS + ":"):
            keys.update(("display", "gui_light"))
        if set(obj) != keys or not obj["elements"]:
            raise ValueError(f"invalid model structure {model}")
        textures = obj["textures"]
        if textures.get("0") != model.replace(":vfx/", ":item/vfx/"):
            raise ValueError(f"unexpected primary texture {model}")
        refs = set()
        for element in obj["elements"]:
            if not element["faces"]:
                raise ValueError(f"missing faces {model}")
            refs.update(face["texture"] for face in element["faces"].values())
        if refs != {"#" + slot for slot in textures}:
            raise ValueError(f"unresolved texture slot {model}")
        used.update(textures.values())
    if used != SPRITES:
        raise ValueError("external, missing or unused textures")
    for key in SPRITES:
        texture = path("textures", key, ".png")
        png = files[texture]
        if len(png) < 33 or png[:16] != b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR":
            raise ValueError(f"invalid PNG header {key}")
        width, height = struct.unpack_from(">II", png, 16)
        frames, ticks = STRIPS.get(key.rsplit("/", 1)[1], (1, 0))
        if not 0 < width <= 256 or height != width * frames:
            raise ValueError(f"invalid sprite dimensions {key}")
        if ticks and json.loads(files[texture + ".mcmeta"]) != {
                "animation": {"frametime": ticks, "interpolate": True}}:
            raise ValueError(f"invalid animation metadata {key}")


def build(source):
    with ZipFile(source) as z:
        preview.unique(z)
        allowed = {p for p in manifest() if not p.startswith(f"assets/{ICONS}/")}
        if set(z.namelist()) != allowed:
            raise ValueError("expected only the 34 original VFX and their assets")
        files = {name: preview.read_file(z, name) for name in allowed}
        header = json.loads(files["pack.mcmeta"])["pack"]
        if any(header[k] != [97, 1] for k in ("min_format", "max_format")):
            raise ValueError("requires the 26.3 (97.1) VFX preview")
        files["pack.mcmeta"] = encoded({"pack": {
            "min_format": [97, 1], "max_format": [97, 1],
            "description": "栖灯云城 · 浮岛菜单与特效 · 26.3",
        }})
        for stem, name, _, size, span in preview.ICONS:
            assets = preview.icon_assets(z, stem, name, size, span)
            for entry, data in assets.items():
                files[entry.removeprefix("resourcepack/")] = data
            key = f"{ICONS}:{name}"
            files[path("items", key)] = encoded(route(ROUTES[key]))
    validate(files)
    data = preview.archive(files)
    preview.verify(BytesIO(data), files)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=preview.SOURCE)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    parser.add_argument("--check", action="store_true", help="compare with an existing output, no writes")
    parser.add_argument("--list", action="store_true", help="show all minecraft:item_model IDs and paths")
    args = parser.parse_args()
    try:
        data = build(args.source)
        if args.out.suffix.lower() != ".zip":
            raise ValueError("expected a ZIP output")
        if not args.check and not args.out.exists():
            with args.out.open("xb") as stream:
                stream.write(data)
        if args.out.stat().st_size != len(data) or args.out.read_bytes() != data:
            raise ValueError("existing ZIP differs from a fresh build; choose a new --out")
    except (OSError, BadZipFile, ValueError, TypeError, KeyError, AttributeError, IndexError) as exc:
        parser.error(str(exc))
    # Same ID as Java UUID.nameUUIDFromBytes(("qideng-sky-" + sha1Hex).getBytes(US_ASCII)).
    digest = sha1(data).hexdigest()
    uid = UUID(bytes=md5(("qideng-sky-" + digest).encode("ascii"), usedforsecurity=False).digest(), version=3)
    print(f"97.1 | 34 VFX + 3 icons | {len(SPRITES)} textures | {len(STRIPS)} animations | "
          f"{len(manifest())} files | {len(data)} bytes")
    print("SHA-1", digest)
    print("SHA-256", sha256(data).hexdigest())
    print("Pack UUID", uid)
    if args.list:
        for key, model in ROUTES.items():
            print(key, "->", model)


if __name__ == "__main__":
    main()
