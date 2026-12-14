"""Produce a candidate, never rewrite the running server's file."""
from pathlib import Path
import argparse
import hashlib
import yaml


def prepare(raw):
    config = yaml.safe_load(raw)
    advanced = config["location-finder"]["advanced-search"]
    if advanced["allow-chunk-generation"] is not True or advanced["concurrent-candidate-hard-limit"] != 1:
        raise ValueError("Expected the reviewed single-candidate OlEncounters baseline")
    small = config["meteor-types"]["small"]
    if small["location"]["preset"] != "any_surface" or small["schematic"] != "qd_forest_camp.schem":
        raise ValueError("Unexpected small encounter profile")
    if not config["location-finder"]["presets"]["flat_surface"]["require-flat"]:
        raise ValueError("Flat surface preset must actually sample terrain")
    # Preserve all other bytes, including localized features and existing loot.
    old = b"allow-chunk-generation: true", b"      preset: any_surface"
    new = b"allow-chunk-generation: false", b"      preset: flat_surface"
    for before, after in zip(old, new):
        if raw.count(before) != 1:
            raise ValueError("Ambiguous source configuration")
        raw = raw.replace(before, after)
    advanced["allow-chunk-generation"] = False
    small["location"]["preset"] = "flat_surface"
    if config != yaml.safe_load(raw):
        raise ValueError("Unexpected configuration change")
    return raw


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    out = prepare(args.source.read_bytes())
    with args.candidate.open("xb") as f:
        f.write(out)
    print(hashlib.sha256(out).hexdigest())
