"""Build a standalone 26.3 VFX preview from HudPackGenerator's ZIP, offline."""

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import struct
from zipfile import BadZipFile, ZipFile, ZipInfo, ZIP_DEFLATED


ROOT = "assets/qiandeng/"
ROUTER = "assets/minecraft/models/item/echo_shard.json"
FRAMES = {
    **{9100 + i: f"gs_slash_f{i}" for i in range(6)},
    **{9106 + i: f"gs_shock_f{i}" for i in range(3)},
    **{9110 + i: f"sp_lance_f{i}" for i in range(5)},
    9120: "st_pillar",
    **{9121 + i: f"st_nova_f{i}" for i in range(4)},
    9125: "st_crystal",
    9130: "cb_muzzle", 9131: "cb_bolt", 9132: "fx_hit", 9133: "fx_aegis",
    **{9140 + i: f"sr_slash_f{i}" for i in range(3)},
    9143: "sr_seal", 9144: "sr_halo", 9145: "sr_bloom", 9146: "sr_hit",
    9147: "sr_aegis", 9148: "sr_ribbon", 9149: "sr_dart",
}
TEXTURES = set(FRAMES.values()) | {"gs_ring", "sp_ring", "st_seal"}
STRIPS = {"st_pillar": (8, 2), "cb_bolt": (4, 1)}


def encoded(value):
    return (json.dumps(value, separators=(",", ":"), allow_nan=False) + "\n").encode()


def read_assets(src):
    if len(src.namelist()) != len(set(src.namelist())):
        raise ValueError("duplicate input ZIP entry")

    def read(name):
        if src.getinfo(name).file_size > 1024 * 1024:
            raise ValueError(f"unexpected asset size: {name}")
        return src.read(name)

    # Treat the old vanilla override only as an index. All output paths are local constants.
    overrides = json.loads(read(ROUTER))["overrides"]
    expected = [{"predicate": {"custom_model_data": n}, "model": "qiandeng:vfx/" + name}
                for n, name in FRAMES.items()]
    if overrides != expected:
        raise ValueError("unexpected upstream model ID map")
    assets = {"pack.mcmeta": encoded({"pack": {
        "min_format": [97, 1], "max_format": [97, 1],
        "description": "Qiandeng | VFX developer preview for 26.3",
    }})}
    referenced = set()
    for name in FRAMES.values():
        path = ROOT + "models/vfx/" + name + ".json"
        model = json.loads(read(path))
        if set(model) != {"textures", "elements"} or not model["elements"]:
            raise ValueError(f"unexpected model structure: {path}")
        textures = model["textures"]
        slots = set()
        for element in model["elements"]:
            if not element["faces"]:
                raise ValueError(f"missing faces: {path}")
            for face in element["faces"].values():
                ref = face["texture"]
                if not ref.startswith("#") or ref[1:] not in textures:
                    raise ValueError(f"missing texture slot {ref} in {path}")
                slots.add(ref[1:])
        if slots != set(textures) or textures.get("0") != "qiandeng:item/vfx/" + name:
            raise ValueError(f"unused or mismatched texture in {path}")
        referenced.update(textures.values())
        assets[path] = encoded(model)
        assets[ROOT + "items/vfx/" + name + ".json"] = encoded({
            "model": {"type": "minecraft:model", "model": "qiandeng:vfx/" + name}
        })
    if referenced != {"qiandeng:item/vfx/" + name for name in TEXTURES}:
        raise ValueError("incomplete or external texture references")
    for name in sorted(TEXTURES):
        path = ROOT + "textures/item/vfx/" + name + ".png"
        png = read(path)
        if png[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" or len(png) < 33:
            raise ValueError(f"bad PNG header: {path}")
        w, h = struct.unpack_from(">II", png, 16)
        frames, ticks = STRIPS.get(name, (1, 0))
        if not 0 < w <= 256 or h != w * frames:
            raise ValueError(f"unexpected sprite dimensions: {path}")
        assets[path] = png
        if ticks:
            metadata = json.loads(read(path + ".mcmeta"))
            if metadata != {"animation": {"frametime": ticks, "interpolate": True}}:
                raise ValueError(f"unexpected animation metadata: {path}")
            assets[path + ".mcmeta"] = encoded(metadata)
    return assets


def convert(source, target):
    with ZipFile(source) as src:
        assets = read_assets(src)
    data = BytesIO()
    with ZipFile(data, "w", allowZip64=False) as dst:
        for path, content in sorted(assets.items()):
            dst.writestr(ZipInfo(path), content, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(data) as check:
        if set(check.namelist()) != set(assets) or check.testzip() is not None:
            raise ValueError("output ZIP validation failed")
    # Exclusive creation also protects the original pack through symlinks and hard links.
    with target.open("xb") as output:
        output.write(data.getvalue())
    return sha256(data.getvalue()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="HudPackGenerator ZIP")
    parser.add_argument("target", type=Path, help="new preview ZIP, must not already exist")
    parser.add_argument("--list", action="store_true", help="print CMD to item_model mapping")
    args = parser.parse_args()
    try:
        digest = convert(args.source, args.target)
    except (BadZipFile, OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        parser.error(str(exc))
    print(f"97.1 | {len(FRAMES)} items | {len(TEXTURES)} textures | SHA-256 {digest}")
    if args.list:
        for cmd, name in FRAMES.items():
            print(f"{cmd}  qiandeng:vfx/{name}")


if __name__ == "__main__":
    main()
