"""Build and verify a small CraftEngine 26.11 resource project, entirely offline."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import struct
from zipfile import BadZipFile, ZipFile, ZipInfo


SOURCE = Path(__file__).resolve().parents[1] / "build/qiandeng-vfx-preview.zip"
NS = "qideng_sky"
ASSETS = f"resourcepack/assets/{NS}/"
# Source stem, CE item path, display name, texture edge, model width.
ICONS = (
    ("sr_halo", "plaza_halo", "<!i><aqua>云环广场", 96, 36),
    ("sr_bloom", "tea_bloom", "<!i><light_purple>茶花小憩", 64, 36),
    ("sr_seal", "sky_seal", "<!i><gold>云城纪念印", 128, 44),
)


def pack_meta(enabled):
    return (f"enable: {str(enabled).lower()}\nnamespace: {NS}\n"
            'version: "1.0"\ndescription: "Qideng sky menu icons"\n').encode()


def definitions(fallback=False):
    # The keys are content IDs. The base material is never a definition key.
    lines = ["items:"]
    for _, name, title, _, _ in ICONS:
        lines.extend([
            f"  {NS}:{name}:",
            "    material: paper",
            "    custom_model_data: 0",
            *([] if fallback else [f"    item_model: {NS}:{name}"]),
            "    data:",
            f'      item_name: "{title}"',
        ])
        if fallback:
            lines += ["      components:", "        minecraft:custom_model_data:",
                      f'          strings: ["{NS}:{name}"]']
        else:
            lines += ["    model:", "      type: minecraft:model", f"      path: {NS}:item/sky/{name}"]
    return ("\n".join(lines) + "\n").encode("utf-8")


def read_file(z, key):
    if z.getinfo(key).file_size > 1024 * 1024:
        raise ValueError(f"unexpectedly large entry {key}")
    return z.read(key)


def unique(z):
    if len(z.namelist()) != len(set(z.namelist())):
        raise ValueError("duplicate ZIP path")


def icon_assets(z, stem, name, size, span, fallback=False):
    route = json.loads(read_file(z, f"assets/qiandeng/items/vfx/{stem}.json"))
    if route != {"model": {"type": "minecraft:model", "model": f"qiandeng:vfx/{stem}"}}:
        raise ValueError(f"wrong upstream route for {stem}")
    model = json.loads(read_file(z, f"assets/qiandeng/models/vfx/{stem}.json"))
    if (set(model) != {"textures", "elements"} or len(model["elements"]) != 1
            or model["textures"] != {"0": f"qiandeng:item/vfx/{stem}"}):
        raise ValueError(f"unexpected upstream model {stem}")
    plane = model["elements"][0]
    faces = plane["faces"]
    if (set(faces) != {"up", "down"} or any(f["texture"] != "#0" for f in faces.values())
            or any(plane["from"][i] != 8 - span/2 or plane["to"][i] != 8 + span/2 for i in (0, 2))
            or plane["rotation"]["angle"] != 0):
        raise ValueError(f"expected a centered flat VFX plane for {stem}")
    image = read_file(z, f"assets/qiandeng/textures/item/vfx/{stem}.png")
    if (image[:16] != b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" or len(image) < 33
            or struct.unpack_from(">II", image, 16) != (size, size)):
        raise ValueError(f"wrong texture or dimensions for {stem}")

    # The VFX plane lies in XZ. Turn it towards the viewer and fit 14 of 16 GUI units.
    scale = round(14 / span, 6)
    view = {"rotation": [90, 0, 0], "scale": [scale] * 3}
    model["display"] = {"gui": view, "fixed": view}
    if fallback:
        for key, width in [("firstperson_righthand", 9), ("firstperson_lefthand", 9),
                           ("thirdperson_righthand", 6), ("thirdperson_lefthand", 6), ("ground", 6)]:
            model["display"][key] = {"rotation": [90, 0, 0], "scale": [round(width / span, 6)] * 3}
    model["gui_light"] = "front"
    model["textures"]["0"] = f"{NS}:item/sky/{name}"
    return {
        ASSETS + f"models/item/sky/{name}.json": (json.dumps(model, allow_nan=False, separators=(",", ":")) + "\n").encode(),
        ASSETS + f"textures/item/sky/{name}.png": image,
    }


PAPER = "resourcepack/assets/minecraft/items/paper.json"


def paper_select():
    # Exact strings avoid claiming a range of other plugins' numeric model IDs.
    return {"model": {
        "type": "minecraft:select", "property": "minecraft:custom_model_data", "index": 0,
        "cases": [{"when": f"{NS}:{name}", "model": {
            "type": "minecraft:model", "model": f"{NS}:item/sky/{name}"}} for _, name, *_ in ICONS],
        "fallback": {"type": "minecraft:model", "model": "minecraft:item/paper"},
    }}


def project(source, enabled=False, fallback=False):
    files = {"pack.yml": pack_meta(enabled), "configuration/icons.yml": definitions(fallback)}
    if fallback:
        files[PAPER] = (json.dumps(paper_select(), separators=(",", ":")) + "\n").encode()
    with ZipFile(source) as z:
        unique(z)
        meta = json.loads(read_file(z, "pack.mcmeta"))["pack"]
        if any(meta[k] != [97, 1] for k in ("min_format", "max_format")):
            raise ValueError("expected the Minecraft 26.3 (97.1) preview")
        for stem, name, _, size, span in ICONS:
            files.update(icon_assets(z, stem, name, size, span, fallback))
    return files


def archive(files):
    # Fixed timestamps, sorted names and no compression for reproducibility across zlib versions.
    output = BytesIO()
    with ZipFile(output, "w", allowZip64=False) as z:
        for path, data in sorted(files.items()):
            info = ZipInfo(path)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, data)
    return output.getvalue()


def verify(source, files):
    with ZipFile(source) as z:
        unique(z)
        if set(z.namelist()) != set(files):
            raise ValueError("missing or unexpected CE project path")
        for path, expected in files.items():
            if read_file(z, path) != expected:
                raise ValueError(f"CE project differs at {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=SOURCE, help="97.1 VFX preview ZIP")
    parser.add_argument("--enabled", action="store_true", help="expect or export an enabled CE project for an isolated lab")
    parser.add_argument("--paper-fallback", action="store_true", help="use an exact string selector on the client paper model")
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument("--out", type=Path, help="new CE resource project ZIP (never overwritten)")
    operation.add_argument("--check", type=Path, help="verify an existing CE project against the source preview")
    args = parser.parse_args()
    try:
        files = project(args.source, args.enabled, args.paper_fallback)
        payload = archive(files)
        verify(BytesIO(payload), files)
        if args.check:
            verify(args.check, files)
        if args.out:
            if args.out.suffix.lower() != ".zip":
                raise ValueError("output must be a .zip file")
            with args.out.open("xb") as stream:
                stream.write(payload)
    except (OSError, BadZipFile, KeyError, TypeError, ValueError, IndexError, AttributeError) as exc:
        parser.error(str(exc))
    print(f"CE 26.11 | namespace={NS} | enabled={args.enabled} | items={len(ICONS)} | files={len(files)}")
    print("Rebuilt ZIP SHA-256", sha256(payload).hexdigest())


if __name__ == "__main__":
    main()
