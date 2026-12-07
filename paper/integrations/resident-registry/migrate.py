"""Build one canonical resident candidate from original server registries and witnesses."""

from __future__ import annotations

import argparse
import json
from math import dist
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from agent_mc_harness.resident_roster import (
    DRIVER_CAPABILITIES,
    ResidentRoster,
    label_key,
)


def unique_pairs(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key in resident evidence")
        result[key] = value
    return result


def read_json(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_pairs)
    if not isinstance(value, dict):
        raise TypeError("expected a resident evidence object")
    return value


def read_yaml(path: Path) -> dict:
    import yaml

    class EvidenceLoader(yaml.SafeLoader):
        pass

    def mapping(loader, node):
        return unique_pairs(loader.construct_pairs(node, deep=True))

    EvidenceLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, mapping)
    value = yaml.load(path.read_text(encoding="utf-8-sig"), Loader=EvidenceLoader)
    if not isinstance(value, dict):
        raise TypeError("expected a YAML resident evidence object")
    return value


def index(rows, field: str) -> dict:
    result = {}
    for row in rows:
        value = row[field]
        if not isinstance(value, str) or value in result:
            raise ValueError(f"duplicate or invalid {field}")
        result[value] = row
    return result


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def row_for(character: str, display_name: str, personality: str, body: dict, driver: str, profile: dict, skin=None) -> dict:
    def channel(aliases):
        return list({label_key(alias): alias for alias in aliases}.values())

    row = {
        "characterId": character,
        "displayName": display_name,
        "personality": personality,
        "voice": profile["voice"],
        "voiceRange": profile.get("range", 8),
        "aliases": {"text": channel(profile.get("aliases", [])), "spoken": channel(profile.get("spokenAliases", []))},
        "body": body,
        "driver": driver,
        "capabilities": sorted(DRIVER_CAPABILITIES[driver]),
    }
    if skin is not None:
        row["appearance"] = {"skin": skin}
    return row


def hosted_rows(health, hosted_config, hosted_port, voices, skins, old_profiles):
    bindings = index(hosted_port["bindings"], "residentId")
    active = {}
    for role in health["roles"]:
        if role.get("bodyKind") != "villager":
            continue
        resident_id = role["health"]["extra"]["residentId"]
        require(resident_id not in active, "duplicate hosted resident in the supervisor")
        active[resident_id] = role
    require(active.keys() == bindings.keys(), "loaded hosted residents differ from the reviewed body bindings")
    rows, memory_links = [], []
    for resident_id, binding in bindings.items():
        role, definition, voice = active[resident_id], hosted_config["villagers"][resident_id], voices[resident_id]
        body = binding["bodyId"]
        require(body == definition["entityUuid"] == role["bodyId"] == role["health"]["extra"]["bodyId"] == voice["id"],
                "hosted resident original body mismatch")
        require(voice["kind"] == "villager" and voice["name"] == definition["name"], "hosted resident voice identity mismatch")
        require(role["running"] is True and role["health"]["connected"] is True
                and type(role["unknownRequests"]) is int and role["unknownRequests"] == 0,
                "hosted resident admission or receipts are unsettled")
        rows.append(row_for(role["characterId"], definition["name"], definition["persona"],
                            {"kind": "villager", "residentId": resident_id, "uuid": body}, "hosted_villager", voice, skins.get(resident_id)))
        if profile := old_profiles.get(resident_id):
            require(profile["bodyUuid"] == body, "historical villager persona belongs to a different body")
            old_id = profile.get("characterId") or body
            if old_id != role["characterId"]:
                memory_links.append({"residentId": resident_id, "oldCharacterId": old_id, "canonicalCharacterId": role["characterId"]})
    return rows, memory_links


def folkways_rows(native, dialogue, profiles, voices, skins):
    bodies = index(native["residents"], "bodyUuid")
    roles = index(dialogue["residents"], "residentId")
    by_body = index(dialogue["residents"], "bodyUuid")
    require(native["status"] == "ready" and bodies.keys() == by_body.keys() and roles.keys() == profiles.keys()
            and native["registeredCount"] == len(bodies),
            "Folkways bodies differ between the authoritative roster, dialogue and memory profiles")
    rows = []
    for resident_id, resident in roles.items():
        body, profile, voice = resident["bodyUuid"], profiles[resident_id], voices[resident_id]
        observed = bodies[body]
        require(body == profile["bodyUuid"] == voice["id"] and resident["colonyUuid"] == native["colonyId"],
                "Folkways original body or colony mismatch")
        require(voice["kind"] == "folkways" and observed["name"] == voice["name"], "Folkways voice identity mismatch")
        rows.append(row_for(profile["characterId"], observed["name"], profile["persona"], {
            "kind": "folkways", "residentId": resident_id, "uuid": body, "world": native["world"], "colonyId": native["colonyId"],
        }, "folkways_native", voice, skins.get(observed["roleId"])))
    return rows


def service_rows(realm, definitions, witness, service_profiles, known_voices):
    bodies = index(witness["matches"], "uuid")
    require(0 < len(realm) <= 160 and realm.strip() == realm, "service resident realm must be stable")
    require(not witness["readErrors"] and definitions.keys() == service_profiles.keys(), "service resident evidence is incomplete")
    rows = []
    for resident_id, definition in definitions.items():
        position, body = definition["location"], definition["entity-uuid"]
        world = position["world"]
        evidence = bodies[body]
        anchor = [position[axis] for axis in "xyz"]
        region = evidence["region"].replace("\\", "/").split("/", 1)[0]
        require(evidence["entityId"] == "minecraft:villager" and evidence["health"] > 0 and region == world
                and dist(anchor, evidence["position"]) <= 2, "original service resident differs from the fixed post")
        public_world = "minecraft:overworld" if world == "world" else f"minecraft:{world}"
        profile = service_profiles[resident_id]
        require(set(profile) <= {"voice", "aliases", "spokenAliases", "range"} and profile["voice"] in known_voices,
                "service resident voice is not a reviewed existing profile")
        character = str(uuid5(NAMESPACE_URL, f"{realm}/service-resident/{resident_id}"))
        rows.append(row_for(character, definition["display-name"], definition["personality"]["system-prompt"], {
            "kind": "villager", "residentId": resident_id, "uuid": body, "world": public_world, "anchor": anchor,
        }, "service_villager", profile))
    require(len(bodies) == len(rows), "unexpected NPCSpeak entity in service evidence")
    return rows


def derive_voice(roster: ResidentRoster, voice_base: dict) -> dict:
    require(voice_base.get("schema") == 1, "unsupported voice evidence schema")
    bodies = {resident.body.resident_id: resident.body.uuid for resident in roster.residents}
    canonical_entities = set(bodies.values())
    preserved = []
    for row in voice_base["roles"]:
        resident_id, body_id = row.get("residentId"), row["id"]
        if resident_id in bodies or body_id in canonical_entities:
            require(bodies.get(resident_id) == body_id, "voice profile would replace a different original binding")
        else:
            preserved.append(row)
    return {"schema": 1, "roles": preserved}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--realm", required=True)
    for name in ("hosted-health", "hosted-config", "hosted-port", "historic-harness", "voice-base", "folkways-native",
                 "folkways-dialogue", "folkways-harness", "citizens", "service-directory", "service-witness", "service-profiles", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    args = parser.parse_args()
    base = read_json(args.voice_base)
    voices = index([row for row in base["roles"] if "residentId" in row], "residentId")
    appearance = read_yaml(args.citizens)
    skins = appearance["skins"]
    hosted, memory_links = hosted_rows(read_json(args.hosted_health), read_yaml(args.hosted_config), read_json(args.hosted_port),
                                      voices, skins, index(read_json(args.historic_harness)["profiles"], "residentId"))
    hosted_bodies = {row["body"]["residentId"]: row["body"]["uuid"] for row in hosted}
    require(all(hosted_bodies.get(role) == body for role, body in appearance.get("camp-bodies", {}).items()),
            "camp appearance was bound to a different original body")
    folkways = folkways_rows(read_json(args.folkways_native), read_json(args.folkways_dialogue),
                            index(read_json(args.folkways_harness)["profiles"], "residentId"), voices, skins)
    service = service_rows(args.realm, {file.stem: read_yaml(file) for file in sorted(args.service_directory.glob("*.yml"))},
                           read_json(args.service_witness), read_json(args.service_profiles), {row["voice"] for row in base["roles"]})
    require(bool(hosted) and bool(folkways) and bool(service), "all three resident sources must have evidence")
    roster = ResidentRoster.model_validate({"schema": 1, "residents": hosted + folkways + service})
    hide_native = appearance.get("hide-native", True)
    require(type(hide_native) is bool, "invalid native appearance visibility setting")
    args.output.mkdir()
    outputs = {
        "resident-roster.json": roster.model_dump(by_alias=True, exclude_none=True, mode="json"),
        "npc-voices.json": derive_voice(roster, base),
        "migration-evidence.json": {"schema": 1, "counts": {"hosted_villager": len(hosted), "folkways_native": len(folkways),
            "service_villager": len(service)}, "historicalMemoryLinks": memory_links, "serviceCharactersConfirmedFromOriginalBodies": True},
    }
    for name, data in outputs.items():
        with (args.output / name).open("x", encoding="utf-8") as stream:
            json.dump(data, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
    with (args.output / "FolkwaysCitizens-config.yml").open("x", encoding="utf-8") as stream:
        stream.write(f"hide-native: {'true' if hide_native else 'false'}\n")


if __name__ == "__main__":
    main()
