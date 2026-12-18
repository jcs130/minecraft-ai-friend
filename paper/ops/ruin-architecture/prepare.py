"""Prepare offline, reviewable 1.21.1 ruins on a verified cold copy, in an empty output directory."""

import argparse
import json
from collections import Counter
from importlib import import_module
from pathlib import Path

import yaml
from forge import landings
from forge.anvil import AIR, Snapshot, digest, require
from forge.guard import ABOVE_OR_SIDE, filter_scene, room_box
from forge.model import PLACED_FLUID, Blocks, Scene, box_bounds
from forge.stage import write_terrain
from forge.walk import Walk

CATALOG = "a6762df6cd892ca3b6d8f2cfc9a7eaff814ae7a10d4a32445e6c0ec3c636bdf9"
DESIGNS = {
    "deep_mineworks": "mine",
    "sunken_dynasty": "dynasty",
    "undead_crypt": "crypt",
    "creeping_crypt": "root",
    "bunker": "fort",
    "illager_camp": "camp",
    "aincrad_01": "keep",
    "corsair_cove": "ship",
    "ember_foundry": "heat",
    "frost_keep": "frost",
    "jungle_covenant": "jungle",
    "sky_watch": "gale",
    "tide_sanctum": "tide",
    "void_citadel": "echo",
    "winter_manor": "dance",
}


def safety(a):
    disturbed = set()
    loose = {
        "red_sand",
        "sand",
        "gravel",
        "suspicious_sand",
        "suspicious_gravel",
        "dragon_egg",
    }
    for (x, y, z), (m, attrs) in a.cells.items():
        # Any new fluid must be sealed on its sides and at its base. Redstone,
        # waterlogged plants and air pockets beside a new source count as leaks.
        if m in PLACED_FLUID or ("waterlogged", "true") in attrs:
            for dx, dy, dz in ABOVE_OR_SIDE:
                if dy > 0 or dx == dy == dz == 0:
                    continue
                pt = x + dx, y + dy, z + dz
                n, props = a.at(*pt)
                if (
                    n not in PLACED_FLUID
                    and ("waterlogged", "true") not in props
                    and not a.blocks.solid(n)
                ):
                    disturbed.add((pt, "unsealed " + n))
        if m not in AIR:
            continue
        for dx, dy, dz in ABOVE_OR_SIDE:
            if dy < 0 or dx == dy == dz == 0:
                continue
            pt = x + dx, y + dy, z + dz
            n, props = a.at(*pt)
            if (
                n in PLACED_FLUID
                or n == "missing"
                or ("waterlogged", "true") in props
                or dy
                and (n in loose or n.endswith("_concrete_powder"))
            ):
                disturbed.add((pt, n))
    require(
        not disturbed,
        f"{a.id}: flow or gravity into newly cleared space ({len(disturbed)}): {sorted(disturbed)[:5]}",
    )
    if a.id == "deep_mineworks":
        for i in range(-6, 7):
            x, y, z = a.room(0).pos(i, 0, 5)
            require(
                a.at(x, y, z)
                == a.blocks.state("powered_rail:shape=east_west,powered=true")
                and a.name(x, y - 1, z) == "redstone_block"
                and a.name(x, y + 1, z) in AIR,
                "rail incomplete",
            )
        require(
            all(a.name(-157, y, 987) in AIR | {"glass"} for y in range(-13, 69)),
            "blocked shaft",
        )


def build_site(s, b, key):
    a = Scene(s, b, key)
    import_module("forge." + DESIGNS[key]).design(a)
    landings.build(a)
    filter_scene(a)
    landings.verify(a)
    a.site["architecture-revision"] = 1
    safety(a)
    w = Walk(a)
    rooms = w.check()
    a.site["exit-path"] = w.exit_path(room_box(a))
    for k in (
        "entry",
        "world",
        "name",
        "icon",
        "expedition",
        "reward",
        "conquest-floor",
        "minimum-combat-level",
        "approach",
    ):
        if k == "approach" and key in landings.TERMINALS:
            continue
        require(
            s.sites[key].get(k) == a.site.get(k), f"{key} changed protected field {k}"
        )
    for i, room in enumerate(a.rooms):
        require(
            room["radius"] == s.sites[key]["rooms"][i]["radius"], "arena radius changed"
        )
    proof = {
        "id": key,
        "world": a.world,
        "changed": len(a.cells),
        "reserved": dict(a.held),
        "respectedHistory": True,
        "survey": a.anchors,
        "rooms": rooms,
        "bounds": box_bounds(a.cells) if a.cells else [],
        "paths": w.routes,
        "replaced": Counter(s.block(a.world, *pt) for pt in a.cells),
        "palette": Counter(t[0] for t in a.cells.values()),
    }
    return a, proof


def stable_dump(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def prepare(root, catalog, out, keys, check_only=False):
    require(
        keys and set(keys) <= set(DESIGNS) and len(keys) == len(set(keys)),
        "invalid entry selection",
    )
    root = Path(root).resolve(strict=True)
    dest = Path(out).resolve()
    require(
        not dest.exists() and dest != root and root not in dest.parents,
        "use a fresh output outside the snapshot",
    )
    require(
        not any((p / "server.properties").exists() for p in dest.parents),
        "never stage inside an instance",
    )
    s = Snapshot(root)
    require(
        digest(s.catalog) == CATALOG and set(s.sites) == set(DESIGNS),
        "unreviewed encounter baseline",
    )
    b = Blocks(catalog)
    data = yaml.safe_load(s.catalog)
    scenes = []
    reports = []
    for name in keys:
        scene, proof = build_site(s, b, name)
        print(
            "PASS",
            name,
            proof["changed"],
            "cells,",
            len(proof["paths"]),
            "route segments",
            flush=True,
        )
        data["sites"][name] = scene.site
        scenes.append(scene)
        reports.append(proof)
        s.cache.clear()
    yml = yaml.safe_dump(data, allow_unicode=True, sort_keys=False, width=240).encode(
        "utf8"
    )
    require(yaml.safe_load(yml) == data, "configuration failed round trip")
    manifest = {
        "schemaVersion": 1,
        "allSites": len(keys) == len(DESIGNS),
        "stagedTerrain": not check_only,
        "sourceConfig": digest(s.catalog),
        "config": digest(yml),
        "sites": reports,
    }
    dest.mkdir(parents=True)
    if not check_only:
        manifest["regions"] = write_terrain(s, b, scenes, dest)
    with (dest / "dungeons.yml").open("xb") as h:
        h.write(yml)
    require(
        (root / "plugins/AgentFriend/dungeons.yml").read_bytes() == s.catalog,
        "catalog changed",
    )
    with (dest / "review.json").open("x", encoding="utf8") as h:
        h.write(stable_dump(manifest) + "\n")
    print(
        "OK",
        sum(r["changed"] for r in reports),
        "changes in",
        sum(len(u["chunks"]) for u in manifest.get("regions", [])),
        "chunks,",
        len(manifest.get("regions", [])),
        "regions",
        "catalog",
        digest(yml),
    )
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument(
        "--sites", nargs="+", choices=list(DESIGNS), default=list(DESIGNS)
    )
    o = parser.parse_args()
    prepare(o.snapshot, o.catalog, o.out, o.sites, o.check_only)
