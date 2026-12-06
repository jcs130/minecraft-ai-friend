"""Build an opt-in TLM model pack from named SkinsRestorer presets."""

import argparse
import base64
import hashlib
import json
import re
import struct
import urllib.request
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


NAMESPACE = "qiandengji_player_skins"
PRESET = re.compile(r"afu_[a-z0-9_]{1,48}")
TEXTURE = re.compile(r"https?://textures\.minecraft\.net/texture/[0-9a-f]{64}")
PNG_HEADER = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def skin_data(directory, preset):
    row = json.loads((directory / f"{preset}.customskin").read_text(encoding="utf-8"))
    if not base64.b64decode(row["signature"], validate=True):
        raise ValueError(f"Preset {preset} has no signed texture")
    prop = json.loads(base64.b64decode(row["value"], validate=True))
    skin = prop["textures"]["SKIN"]
    url = skin["url"]
    if not TEXTURE.fullmatch(url):
        raise ValueError(f"Preset {preset} does not use an official skin texture URL")
    model = skin.get("metadata", {}).get("model", "classic")
    if model not in {"slim", "classic"}:
        raise ValueError(f"Unsupported arm geometry in {preset}")
    url = "https://" + url.split("://", 1)[1]
    request = urllib.request.build_opener(NoRedirect())
    with request.open(url, timeout=12) as response:
        png = response.read(65537)
    if len(png) > 65536 or not png.startswith(PNG_HEADER) or len(png) < 24:
        raise ValueError(f"Invalid skin image for {preset}")
    if struct.unpack(">II", png[16:24]) != (64, 64):
        raise ValueError(f"Preset {preset} must use a modern 64×64 skin")
    if hashlib.sha256(png).hexdigest() != url.rsplit("/", 1)[1]:
        raise ValueError(f"Skin bytes differ from their texture ID for {preset}")
    return model, png


def bone(name, pivot, origin, size, base_uv, overlay_uv, inflate=0.25):
    return {"name": name, "pivot": pivot, "cubes": [
        {"origin": origin, "size": size, "uv": base_uv},
        {"origin": origin, "size": size, "uv": overlay_uv, "inflate": inflate},
    ]}


def geometry(model):
    # Independent limbs and these bone names match TLM's normal walk and item animations.
    arm = 3 if model == "slim" else 4
    return {"format_version": "1.10.0", "geometry.model": {
        "texturewidth": 64, "textureheight": 64,
        "visible_bounds_width": 3, "visible_bounds_height": 3.5,
        "visible_bounds_offset": [0, 1.25, 0],
        "bones": [
            bone("body", [0, 12, 0], [-4, 12, -2], [8, 12, 4], [16, 16], [16, 32]),
            bone("head", [0, 24, 0], [-4, 24, -4], [8, 8, 8], [0, 0], [32, 0], 0.5),
            bone("armRight", [-5, 22, 0], [-4-arm, 12, -2], [arm, 12, 4], [40, 16], [40, 32]),
            bone("armLeft", [5, 22, 0], [4, 12, -2], [arm, 12, 4], [32, 48], [48, 48]),
            bone("legRight", [-2, 12, 0], [-4, 0, -2], [4, 12, 4], [0, 16], [0, 32]),
            bone("legLeft", [2, 12, 0], [0, 0, -2], [4, 12, 4], [16, 48], [0, 48]),
        ],
    }}


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def build(directory, presets, output):
    pack_name = "千灯纪 · 玩家皮肤"
    model_list = []
    assets = f"assets/{NAMESPACE}"
    files = {"pack.mcmeta": json_bytes({"pack": {"description": pack_name, "pack_format": 34}})}
    for preset, label in presets:
        model, png = skin_data(directory, preset)
        files[f"{assets}/models/entity/{preset}.json"] = json_bytes(geometry(model))
        files[f"{assets}/textures/entity/{preset}.png"] = png
        model_list.append({"model_id": f"{NAMESPACE}:{preset}", "name": label,
                           "description": ["SkinsRestorer 玩家皮肤预设"]})
    files[f"{assets}/maid_model.json"] = json_bytes({
        "pack_name": pack_name, "version": "1.0.0", "author": ["千灯纪"],
        "description": ["从现有玩家皮肤预设生成。"], "model_list": model_list,
        "icon": f"{NAMESPACE}:textures/entity/{presets[0][0]}.png",
    })
    # The 1.5.3 zip loader discovers namespaces through their directory entries.
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as archive:
        archive.writestr(ZipInfo(f"{assets}/"), b"")
        for name, data in files.items():
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--skin-directory", type=Path, required=True)
    cli.add_argument("--preset", action="append", required=True, metavar="ID=LABEL")
    cli.add_argument("--output", type=Path, required=True)
    args = cli.parse_args()
    presets = []
    for item in args.preset:
        preset, sep, label = item.partition("=")
        if not sep or not PRESET.fullmatch(preset) or not (0 < len(label) <= 48) or not label.isprintable():
            cli.error("--preset must be a valid afu_ preset ID followed by =LABEL")
        if preset in dict(presets):
            cli.error(f"Duplicate preset {preset}")
        presets.append((preset, label))
    if args.output.suffix != ".zip" or args.output.exists():
        cli.error("--output must be a new .zip file")
    build(args.skin_directory, presets, args.output)
    print(f"{len(presets)} models written to {args.output}")


if __name__ == "__main__":
    main()
