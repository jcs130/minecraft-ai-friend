"""Build staged QiandengVoice and Harness configs from a verified Folkways roster."""

from __future__ import annotations

import argparse
import copy
import json
import re
import unicodedata
import uuid
from pathlib import Path

ROLE_ID = re.compile(r"[a-z][a-z0-9_-]{0,47}\Z")
LOCATION = re.compile(r"[a-z0-9_.-]+:[a-z0-9_./-]+\Z")
VOICE_ID = re.compile(r"[A-Za-z0-9_.-]{1,96}\Z")
MAX_VOICE_ROLES = 32
MAX_HARNESS_ROLES = 32


def unique_keys(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def read_json(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_keys)
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must contain an object")
    return value


def canonical_uuid(value: object, field: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{field} must be a UUID")
    try:
        parsed = uuid.UUID(value)
    except ValueError as error:
        raise ValueError(f"{field} must be a UUID") from error
    if not parsed.int or str(parsed) != value:
        raise ValueError(f"{field} must be a canonical non-nil UUID")
    return value


def display_text(value: object, max_length: int, field: str) -> str:
    if (
        not isinstance(value, str)
        or not 1 <= len(value) <= max_length
        or value != value.strip()
        or any(unicodedata.category(char).startswith("C") or char == "§" for char in value)
    ):
        raise ValueError(f"invalid {field}")
    return value


def labels(row: dict) -> set[str]:
    values = [row["name"]]
    for field in ("aliases", "spokenAliases"):
        configured = row.get(field, [])
        if not isinstance(configured, list) or len(configured) > 8:
            raise ValueError(f"invalid {field}")
        values.extend(configured)
    normalized = set()
    for value in values:
        text = display_text(value, 48, "resident name or alias")
        key = unicodedata.normalize("NFKC", text).casefold()
        if any(char in "@/!" for char in key):
            raise ValueError(f"invalid resident name or alias {text!r}")
        normalized.add(key)
    return normalized


def binding_map(receipt: dict, expected_world: str, expected_colony: str) -> dict[str, tuple[str, str]]:
    world = receipt["world"]
    if not isinstance(world, str) or LOCATION.fullmatch(world) is None or world != expected_world:
        raise ValueError("resident readback belongs to a different world")
    colony = canonical_uuid(receipt["colonyId"], "colonyId")
    if colony != canonical_uuid(expected_colony, "expected colony"):
        raise ValueError("resident readback belongs to a different colony")
    bindings = {}
    seen = set()
    for row in receipt["residents"]:
        key = row["roleId"]
        body = canonical_uuid(row["bodyUuid"], "bodyUuid")
        if not isinstance(key, str) or ROLE_ID.fullmatch(key) is None or key in bindings or body in seen:
            raise ValueError("duplicate or invalid native roster role or body")
        bindings[key] = (body, display_text(row["name"], 48, "native resident name"))
        seen.add(body)
    return bindings


def build_configs(
    design: dict,
    receipt: dict,
    voice_base: dict,
    harness_base: dict,
    *,
    expected_world: str,
    expected_colony: str,
    decide_token_file: Path,
) -> dict[str, dict]:
    if design.get("schemaVersion") != 1 or voice_base.get("schema") != 1:
        raise ValueError("unsupported resident or voice schema")
    cohort = design["cohortId"]
    if not isinstance(cohort, str) or ROLE_ID.fullmatch(cohort) is None:
        raise ValueError("invalid resident cohort ID")
    design_rows = design["residents"]
    if not isinstance(design_rows, list) or not 1 <= len(design_rows) <= MAX_VOICE_ROLES:
        raise ValueError("invalid resident design count")
    bodies = binding_map(receipt, expected_world, expected_colony)
    if set(bodies) != {row["roleId"] for row in design_rows} or len(bodies) != len(design_rows):
        raise ValueError("native roster roles do not match the planned cohort")
    voice = copy.deepcopy(voice_base)
    harness = copy.deepcopy(harness_base)
    existing_voice = voice["roles"]
    existing_profiles = harness["profiles"]
    if len(existing_voice) + len(bodies) > MAX_VOICE_ROLES or len(existing_profiles) + len(bodies) > MAX_HARNESS_ROLES:
        raise ValueError("existing and new residents exceed service profile limits")
    known_bodies = {row["id"] for row in existing_voice} | {row["bodyUuid"] for row in existing_profiles}
    known_characters = {row.get("characterId") or row["bodyUuid"] for row in existing_profiles}
    known_roles = {row["residentId"] for row in existing_voice if "residentId" in row} | {
        row["residentId"] for row in existing_profiles
    }
    known_labels = set().union(*(labels(entry) for entry in existing_voice))
    observed_bodies = {body for body, _ in bodies.values()}
    bridge = []
    for row in design_rows:
        role = row["roleId"]
        body, observed_name = bodies[role]
        character = canonical_uuid(row["characterId"], "characterId")
        role_id = f"folkways-{cohort}-{role}"
        if ROLE_ID.fullmatch(role_id) is None:
            raise ValueError(f"resident role is too long for the Harness {role!r}")
        if body in known_bodies or character in known_characters or character in observed_bodies or role_id in known_roles:
            raise ValueError(f"resident identity is already in use {role!r}")
        name = display_text(row["name"], 48, "resident name")
        if name != observed_name:
            raise ValueError(f"native resident name does not match the displayed profile for {role!r}")
        persona = display_text(row["persona"], 300, "resident persona")
        voice_id = row["voice"]
        if not isinstance(voice_id, str) or VOICE_ID.fullmatch(voice_id) is None:
            raise ValueError(f"invalid voice for resident {role!r}")
        entry = {
            "id": body,
            "kind": "folkways",
            "name": name,
            "residentId": role_id,
            "voice": voice_id,
            "range": 8,
            "aliases": row.get("aliases", []),
            "spokenAliases": row.get("spokenAliases", []),
        }
        new_labels = labels(entry)
        if known_labels & new_labels:
            raise ValueError(f"resident name or alias is already in use {role!r}")
        known_bodies.add(body)
        known_characters.add(character)
        known_roles.add(role_id)
        known_labels.update(new_labels)
        existing_voice.append(entry)
        existing_profiles.append({"residentId": role_id, "bodyUuid": body, "characterId": character, "persona": persona})
        bridge.append({"residentId": role_id, "bodyUuid": body, "colonyUuid": expected_colony, "persona": persona})
    port = harness.get("port")
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("Harness configuration needs an explicit local port")
    if not decide_token_file.is_absolute():
        raise ValueError("the dialogue token file must have an absolute path")
    token_path = str(decide_token_file)
    configured_token = harness.get("tokenFile")
    if configured_token is not None and Path(configured_token) != decide_token_file:
        raise ValueError("voice bridge token file differs from the selected Harness")
    harness["tokenFile"] = token_path
    endpoint = f"http://127.0.0.1:{port}/v1/villager/decide"
    return {
        "npc-voices.json": voice,
        "folkways-dialogue.json": {
            "schema": 1,
            "decideEndpoint": endpoint,
            "decideTokenFile": token_path,
            "residents": bridge,
        },
        "villager-harness.json": harness,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--design", type=Path, default=Path(__file__).with_name("resident-cohort.json"))
    parser.add_argument("--native-readback", type=Path, required=True)
    parser.add_argument("--voice-base", type=Path, required=True)
    parser.add_argument("--harness-base", type=Path, required=True)
    parser.add_argument("--expected-world", required=True)
    parser.add_argument("--expected-colony", required=True)
    parser.add_argument("--decide-token-file", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True, help="new staging directory")
    args = parser.parse_args()
    try:
        configs = build_configs(
            read_json(args.design),
            read_json(args.native_readback),
            read_json(args.voice_base),
            read_json(args.harness_base),
            expected_world=args.expected_world,
            expected_colony=args.expected_colony,
            decide_token_file=args.decide_token_file,
        )
        args.output.mkdir(parents=True, exist_ok=False)
        for name, data in configs.items():
            (args.output / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except (ValueError, KeyError, TypeError, OSError) as error:
        parser.exit(1, f"Could not stage Folkways roster. {error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
