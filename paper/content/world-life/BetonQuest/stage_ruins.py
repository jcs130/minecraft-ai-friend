"""Merge the two endings into an existing qd_life package, staging a *new* file only."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import re

import yaml


TEMPLATE = Path(__file__).resolve().parent / "QuestPackages/qd_life/package.yml"
ACTIONS = {
    "ruin_escort": "tag add ruin_escort",
    "ruin_seal": "tag add ruin_seal",
    "ruin_visit": "conversation mentor option:ruin_intro",
}
MENTOR = ("conversations", "mentor")
SECTIONS = (("actions",), ("conditions",), MENTOR + ("NPC_options",), MENTOR + ("player_options",))


class UniqueLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        mapping = super().construct_mapping(node, deep)
        if len(mapping) != len(node.value):
            raise ValueError(f"duplicate key at {node.start_mark}")
        return mapping


def section(root, path):
    for key in path:
        root = root[key]
    return root


def merge(source, template):
    # Insert only into known block-style mappings. Keep all other text, comments and UUIDs.
    text = source.decode("utf8")
    newline = "\r\n" if "\r\n" in text else "\n"
    original = yaml.load(text, Loader=UniqueLoader)
    reference = yaml.load(template, Loader=UniqueLoader)
    if original["package"]["version"] != "3.2.0-QUEST-2":
        raise ValueError("unexpected qd_life package version")
    expected = copy.deepcopy(original)
    for path in SECTIONS:
        target = section(expected, path)
        additions = {k: v for k, v in section(reference, path).items() if k.startswith("ruin_")}
        if path == ("actions",) and additions != ACTIONS:
            raise ValueError("unexpected action")
        for k, v in additions.items():
            if k in target and target[k] != v:
                raise ValueError("conflicting entry " + k)
        missing = {k: v for k, v in additions.items() if k not in target}
        if not missing:
            continue
        header = "  " * (len(path) - 1) + path[-1] + ":"
        positions = list(re.finditer(r"(?m)^" + header + r"[ \t]*\r?\n", text))
        if len(positions) != 1:
            raise ValueError("cannot safely insert at " + ".".join(path))
        insert = positions[0].end()
        block = yaml.safe_dump(missing, allow_unicode=True, sort_keys=False, width=1024)
        indent = "  " * len(path)
        text = text[:insert] + "".join(indent + row + newline for row in block.splitlines()) + text[insert:]
        target.update(missing)
    welcome = section(expected, MENTOR + ("NPC_options", "welcome"))
    pointers = welcome["pointers"].split(",")
    if "ruin_story" not in pointers:
        pointers.insert(pointers.index("bye"), "ruin_story")
        updated = ",".join(pointers)
        old = "        pointers: " + welcome["pointers"] + newline
        if text.count(old) != 1:
            raise ValueError("ambiguous mentor welcome")
        text = text.replace(old, "        pointers: " + updated + newline)
        welcome["pointers"] = updated
    if yaml.load(text, Loader=UniqueLoader) != expected:
        raise ValueError("merge changed unrelated package data")
    return text.encode("utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Existing qd_life/package.yml")
    parser.add_argument("--output", type=Path, help="New offline candidate, never overwrite")
    args = parser.parse_args()
    original = args.source.read_bytes()
    template = TEMPLATE.read_bytes()
    result = merge(original, template)
    if merge(result, template) != result:
        raise ValueError("non-idempotent package")
    if args.output:
        with args.output.open("xb") as target:
            target.write(result)
    print(json.dumps({"changed": result != original, "before": hashlib.sha256(original).hexdigest(),
                      "after": hashlib.sha256(result).hexdigest()}))


if __name__ == "__main__":
    main()
