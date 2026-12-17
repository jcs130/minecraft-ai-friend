"""Extract factual ingredient alternatives from an exact, pinned official Java client."""

import argparse
import hashlib
import json
from pathlib import Path
import zipfile

VERSION = "1.21.1"
CLIENTS = {
    VERSION: "30c73b1c5da787909b2f73340419fdf13b9def88",
    "1.21.11": "ba2df812c2d12e0219c489c4cd9a5e1f0760f5bd",
}


def ingredient(spec):
    # Modern recipes encode item ids and #tag names as strings. Convert only
    # ingredient slots, never pattern symbols, group names or outputs.
    if isinstance(spec, list):
        return [ingredient(x) for x in spec]
    if not isinstance(spec, str) or not spec.removeprefix("#").startswith("minecraft:"):
        raise ValueError(f"unsupported ingredient: {spec}")
    return {"tag": spec[1:]} if spec.startswith("#") else {"item": spec}


def extract(jar: Path, version: str = VERSION) -> dict:
    sha1 = CLIENTS[version]
    if hashlib.sha1(jar.read_bytes()).hexdigest() != sha1:
        raise ValueError(f"Expected the official, unmodified Java {version} client JAR")
    recipes, tags = {}, {}
    with zipfile.ZipFile(jar) as archive:
        def read(name):
            return json.loads(archive.read(name))

        def tagged(value):
            if isinstance(value, dict):
                return "tag" in value or any(tagged(v) for v in value.values())
            return isinstance(value, list) and any(tagged(v) for v in value)

        def references(value):
            if isinstance(value, dict):
                if "tag" in value:
                    yield value["tag"]
                for child in value.values():
                    yield from references(child)
            elif isinstance(value, list):
                for child in value:
                    yield from references(child)

        def load_tag(name):
            if name in tags:
                return
            namespace, path = name.split(":", 1)
            values = read(f"data/{namespace}/tags/item/{path}.json")["values"]
            if not all(isinstance(value, str) for value in values):
                raise ValueError(f"Unsupported ingredient tag values: {name}")
            tags[name] = values
            for value in values:
                if value.startswith("#"):
                    load_tag(value[1:])

        for name in sorted(archive.namelist()):
            if not name.startswith("data/minecraft/recipe/") or not name.endswith(".json"):
                continue
            recipe = read(name)
            if recipe.get("type") not in ("minecraft:crafting_shaped", "minecraft:crafting_shapeless"):
                continue
            if version == "1.21.11":
                if "key" in recipe:
                    recipe["key"] = {k: ingredient(v) for k, v in recipe["key"].items()}
                if "ingredients" in recipe:
                    recipe["ingredients"] = ingredient(recipe["ingredients"])
            # Sticks also have a bamboo recipe with a different yield. Keep it
            # available without implicitly repurposing finished items (bed dyes).
            if not tagged(recipe) and not (version == "1.21.11" and name.endswith("/stick_from_bamboo_item.json")):
                continue
            recipe["result"].setdefault("count", 1)
            item = recipe["result"]["id"].removeprefix("minecraft:")
            recipes.setdefault(item, []).append(recipe)
            for tag in references(recipe):
                load_tag(tag)
    return {"version": version, "source": {"url": f"https://piston-data.mojang.com/v1/objects/{sha1}/client.jar",
        "sha1": sha1, "scope": "tagged crafting recipes and transitive item tags; server results remain authoritative"},
        "recipes": recipes, "tags": dict(sorted(tags.items()))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", choices=CLIENTS, default=VERSION)
    parser.add_argument("--jar", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.write_text(json.dumps(extract(args.jar, args.version), ensure_ascii=False, separators=(",", ":"))+"\n",
        encoding="utf-8", newline="")
