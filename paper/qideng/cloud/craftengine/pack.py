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
import re
import struct
import sys
from uuid import UUID
from zipfile import BadZipFile, ZipFile

import preview

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "integrations/qiandeng-hud-pilot"))
from pack26 import FRAMES, STRIPS, TEXTURES, encoded


CLOUD_DIR = Path(__file__).resolve().parents[1]
ART_DIR = CLOUD_DIR / "art"
CONTENT_YML = Path(__file__).resolve().parents[3] / "integrations/qiandeng-hud-pilot/content.yml"
OUTPUT = preview.SOURCE.with_name("qideng-sky-26.3.zip")
VFX = "qiandeng"
ICONS = preview.NS
BANNERS = ("plaza", "forge", "court", "spire")
BANNER_FONT = f"{ICONS}:banners"
BANNER_SPACE = "\ue70f"


def load_gear_specs():
    text = CONTENT_YML.read_text("utf-8")
    specs = []
    section = None
    for line in text.splitlines():
        m_sec = re.match(r"^(materials|weapons|armors|runes|consumables|enhance|commissions):", line)
        if m_sec:
            section = m_sec.group(1)
            continue
        if section in ("weapons", "armors", "runes", "consumables"):
            m_id = re.match(r"^  ([a-z0-9_]+):$", line)
            if m_id:
                item_id = m_id.group(1)
                parent = (
                    "minecraft:item/handheld"
                    if section == "weapons" and item_id.endswith(("_greatsword", "_spear", "_staff"))
                    else "minecraft:item/generated"
                )
                specs.append((item_id, parent))
    if len(specs) != 44 or len({item_id for item_id, _ in specs}) != 44:
        raise ValueError(f"expected 44 unique gear items in content.yml, got {len(specs)}")
    return tuple(specs)


GEAR_SPECS = load_gear_specs()
GEAR_IDS = {item_id: parent for item_id, parent in GEAR_SPECS}
ROUTES = {f"{VFX}:vfx/{name}": f"{VFX}:vfx/{name}" for name in FRAMES.values()}
ROUTES.update({f"{ICONS}:{name}": f"{ICONS}:item/sky/{name}" for _, name, *_ in preview.ICONS})
GEAR_ROUTES = {f"{ICONS}:gear/{item_id}": f"{ICONS}:item/gear/{item_id}" for item_id, _ in GEAR_SPECS}
SPRITES = {f"{VFX}:item/vfx/{name}" for name in TEXTURES}
SPRITES.update(f"{ICONS}:item/sky/{name}" for _, name, *_ in preview.ICONS)
GEAR_SPRITES = {f"{ICONS}:item/gear/{item_id}" for item_id, _ in GEAR_SPECS}
BANNER_TILES = {f"{scene}{idx}" for scene in BANNERS for idx in range(3)}


def path(kind, key, suffix=".json"):
    namespace, name = key.split(":")
    return f"assets/{namespace}/{kind}/{name}{suffix}"


def route(model):
    return {"model": {"type": "minecraft:model", "model": model}}


def banner_font_payload():
    providers = []
    for i, scene in enumerate(BANNERS):
        for n in range(3):
            providers.append({
                "type": "bitmap",
                "file": f"{ICONS}:banner/{scene}{n}.png",
                "ascent": 7,
                "height": 96,
                "chars": [chr(0xe700 + i * 3 + n)],
            })
    providers.append({"type": "space", "advances": {BANNER_SPACE: -1}})
    return {"providers": providers}


def manifest():
    files = {"pack.mcmeta", path("font", BANNER_FONT)}
    for key, model in ROUTES.items():
        files.add(path("items", key))
        files.add(path("models", model))
    for key, model in GEAR_ROUTES.items():
        files.add(path("items", key))
        files.add(path("models", model))
    for key in SPRITES | GEAR_SPRITES:
        files.add(path("textures", key, ".png"))
    for tile in BANNER_TILES:
        files.add(f"assets/{ICONS}/textures/banner/{tile}.png")
    for name in STRIPS:
        files.add(path("textures", f"{VFX}:item/vfx/{name}", ".png.mcmeta"))
    return files


def validate_png(png, key, exact_size=None):
    if len(png) < 33 or png[:16] != b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR":
        raise ValueError(f"invalid PNG header {key}")
    width, height = struct.unpack_from(">II", png, 16)
    if exact_size is not None and (width, height) != exact_size:
        raise ValueError(f"unexpected PNG dimensions {key}: {width}x{height}, expected {exact_size}")
    return width, height


def validate(files):
    expected_manifest = manifest()
    if set(files) != expected_manifest or len(files) != 262 or len(ROUTES) + len(GEAR_ROUTES) != 81:
        raise ValueError("unexpected paths or incomplete model manifest")
    if any(p.startswith("assets/minecraft/") for p in files):
        raise ValueError("forbidden assets/minecraft/ override detected")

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
        raise ValueError("external, missing or unused VFX/compass textures")

    for item, model in GEAR_ROUTES.items():
        item_id = item.split(":gear/", 1)[1]
        if json.loads(files[path("items", item)]) != route(model):
            raise ValueError(f"invalid gear item model route {item}")
        expected_model = {
            "parent": GEAR_IDS[item_id],
            "textures": {"layer0": f"{ICONS}:item/gear/{item_id}"},
        }
        if json.loads(files[path("models", model)]) != expected_model:
            raise ValueError(f"invalid gear model {model}")

    for key in SPRITES:
        texture = path("textures", key, ".png")
        png = files[texture]
        width, height = validate_png(png, key)
        frames, ticks = STRIPS.get(key.rsplit("/", 1)[1], (1, 0))
        if not 0 < width <= 256 or height != width * frames:
            raise ValueError(f"invalid sprite dimensions {key}")
        if ticks and json.loads(files[texture + ".mcmeta"]) != {
                "animation": {"frametime": ticks, "interpolate": True}}:
            raise ValueError(f"invalid animation metadata {key}")

    for key in GEAR_SPRITES:
        item_id = key.split(":item/gear/", 1)[1]
        png = files[path("textures", key, ".png")]
        validate_png(png, key, exact_size=(16, 16))
        disk = (ART_DIR / "items" / f"{item_id}.png").read_bytes()
        if png != disk:
            raise ValueError(f"gear sprite mismatch vs art/items/{item_id}.png")

    seen_tiles = set()
    for tile in sorted(BANNER_TILES):
        png = files[f"assets/{ICONS}/textures/banner/{tile}.png"]
        validate_png(png, tile, exact_size=(192, 192))
        seen_tiles.add(png)
    if len(seen_tiles) != 12:
        raise ValueError("expected 12 unique 192x192 banner tiles")

    font_obj = json.loads(files[path("font", BANNER_FONT)])
    providers = font_obj.get("providers", [])
    bitmaps = providers[:-1]
    if (len(bitmaps) != 12 or providers[-1] != {"type": "space", "advances": {BANNER_SPACE: -1}}
            or {p["chars"][0] for p in bitmaps} != {chr(0xe700 + k) for k in range(12)}
            or {p["file"] for p in bitmaps} != {f"{ICONS}:banner/{t}.png" for t in BANNER_TILES}):
        raise ValueError("invalid Cloud City banners font definition")


def build(source):
    with ZipFile(source) as z:
        preview.unique(z)
        allowed = {f"assets/{VFX}/" + p.removeprefix(f"assets/{VFX}/")
                   for p in manifest() if p.startswith(f"assets/{VFX}/")} | {"pack.mcmeta"}
        if set(z.namelist()) != allowed:
            raise ValueError("expected only the 34 original VFX and their assets")
        files = {name: preview.read_file(z, name) for name in allowed}
        header = json.loads(files["pack.mcmeta"])["pack"]
        if any(header[k] != [97, 1] for k in ("min_format", "max_format")):
            raise ValueError("requires the 26.3 (97.1) VFX preview")
        files["pack.mcmeta"] = encoded({"pack": {
            "min_format": [97, 1], "max_format": [97, 1],
            "description": "栖灯云城 · 图标、场景横幅与特效 · 26.3",
        }})
        for stem, name, _, size, span in preview.ICONS:
            assets = preview.icon_assets(z, stem, name, size, span)
            for entry, data in assets.items():
                files[entry.removeprefix("resourcepack/")] = data
            key = f"{ICONS}:{name}"
            files[path("items", key)] = encoded(route(ROUTES[key]))
    for item_id, parent in GEAR_SPECS:
        key = f"{ICONS}:gear/{item_id}"
        model = GEAR_ROUTES[key]
        files[path("items", key)] = encoded(route(model))
        files[path("models", model)] = encoded({
            "parent": parent,
            "textures": {"layer0": f"{ICONS}:item/gear/{item_id}"},
        })
        files[f"assets/{ICONS}/textures/item/gear/{item_id}.png"] = (ART_DIR / "items" / f"{item_id}.png").read_bytes()
    for tile in sorted(BANNER_TILES):
        files[f"assets/{ICONS}/textures/banner/{tile}.png"] = (ART_DIR / "banners" / f"{tile}.png").read_bytes()
    files[path("font", BANNER_FONT)] = encoded(banner_font_payload())
    validate(files)
    data = preview.archive(files)
    preview.verify(BytesIO(data), files)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=preview.SOURCE)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    parser.add_argument("--force", action="store_true", help="overwrite --out if a fresh build differs")
    parser.add_argument("--check", action="store_true", help="compare with an existing output, no writes")
    parser.add_argument("--list", action="store_true", help="show all minecraft:item_model IDs and paths")
    args = parser.parse_args()
    try:
        data = build(args.source)
        if args.out.suffix.lower() != ".zip":
            raise ValueError("expected a ZIP output")
        if not args.check and (not args.out.exists() or args.force):
            tmp = args.out.with_suffix(".zip.tmp")
            tmp.write_bytes(data)
            tmp.replace(args.out)
        if args.out.stat().st_size != len(data) or args.out.read_bytes() != data:
            raise ValueError("existing ZIP differs from a fresh build; choose a new --out or pass --force")
    except (OSError, BadZipFile, ValueError, TypeError, KeyError, AttributeError, IndexError) as exc:
        parser.error(str(exc))
    # Same ID as Java UUID.nameUUIDFromBytes(("qideng-sky-" + sha1Hex).getBytes(US_ASCII)).
    digest = sha1(data).hexdigest()
    uid = UUID(bytes=md5(("qideng-sky-" + digest).encode("ascii"), usedforsecurity=False).digest(), version=3)
    print(f"97.1 | 34 VFX + 47 icons + 4 banners | {len(SPRITES) + len(GEAR_SPRITES)} item textures | "
          f"{len(BANNER_TILES)} banner tiles | {len(STRIPS)} animations | "
          f"{len(manifest())} files | {len(data)} bytes")
    print("SHA-1", digest)
    print("SHA-256", sha256(data).hexdigest())
    print("Pack UUID", uid)
    if args.list:
        for key, model in {**ROUTES, **GEAR_ROUTES}.items():
            print(key, "->", model)


if __name__ == "__main__":
    main()
