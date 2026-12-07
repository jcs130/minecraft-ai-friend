from uuid import UUID

import pytest
from agent_mc_harness.resident_roster import ResidentRoster
from migrate import derive_voice, folkways_rows, hosted_rows, service_rows

BODY = str(UUID(int=1))
CHARACTER = str(UUID(int=2))
LEGACY_CHARACTER = str(UUID(int=3))
COLONY = str(UUID(int=4))


def test_hosted_migration_preserves_the_active_character_and_records_old_memory_once():
    config = {"villagers": {"xiaoyang": {"entityUuid": BODY, "name": "小阳", "persona": "原来的小阳"}}}
    role = {"bodyKind": "villager", "bodyId": BODY, "characterId": CHARACTER, "running": True, "unknownRequests": 0,
            "health": {"connected": True, "extra": {"residentId": "xiaoyang", "bodyId": BODY}}}
    bindings = {"bindings": [{"residentId": "xiaoyang", "bodyId": BODY, "controllerId": "never export"}], "tokenFile": "never export"}
    history = {"xiaoyang": {"residentId": "xiaoyang", "bodyUuid": BODY, "characterId": LEGACY_CHARACTER}}
    voice = {"residentId": "xiaoyang", "id": BODY, "kind": "villager", "name": "小阳", "voice": "xiao", "range": 10}
    rows, links = hosted_rows({"roles": [role]}, config, bindings, {"xiaoyang": voice}, {}, history)
    roster = ResidentRoster.model_validate({"schema": 1, "residents": rows})
    assert roster.residents[0].character_id == CHARACTER
    assert links == [{"residentId": "xiaoyang", "oldCharacterId": LEGACY_CHARACTER, "canonicalCharacterId": CHARACTER}]
    assert "never export" not in roster.model_dump_json()
    unrelated_tool = {"id": LEGACY_CHARACTER, "kind": "maid", "name": "保留角色", "voice": "maid-voice"}
    assert derive_voice(roster, {"schema": 1, "roles": [voice, unrelated_tool]})["roles"] == [unrelated_tool]
    with pytest.raises(ValueError, match="replace a different original binding"):
        derive_voice(roster, {"schema": 1, "roles": [dict(voice, residentId="another-body-id")]})
    role["unknownRequests"] = 1
    with pytest.raises(ValueError, match="unsettled"):
        hosted_rows({"roles": [role]}, config, bindings, {"xiaoyang": voice}, {}, history)


def test_folkways_uses_existing_character_and_rejects_a_new_or_mismatched_colony():
    native = {"status": "ready", "world": "qiandengji:folkways_settlement", "colonyId": COLONY, "registeredCount": 1,
              "residents": [{"roleId": "farmer", "bodyUuid": BODY, "name": "禾铃"}]}
    dialogue = {"residents": [{"residentId": "farmer", "bodyUuid": BODY, "colonyUuid": COLONY}]}
    profiles = {"farmer": {"bodyUuid": BODY, "characterId": CHARACTER, "persona": "原来的禾铃"}}
    voices = {"farmer": {"id": BODY, "name": "禾铃", "kind": "folkways", "voice": "heling"}}
    rows = folkways_rows(native, dialogue, profiles, voices, {"farmer": "resident-skin"})
    assert rows[0]["characterId"] == CHARACTER
    assert rows[0]["appearance"]["skin"] == "resident-skin"
    dialogue["residents"][0]["colonyUuid"] = str(UUID(int=5))
    with pytest.raises(ValueError, match="colony mismatch"):
        folkways_rows(native, dialogue, profiles, voices, {})


def test_service_requires_verified_original_post_and_creates_stable_independent_persona():
    defs = {"botanist": {"location": {"world": "world", "x": -5, "y": 63, "z": -7}, "entity-uuid": BODY,
                        "display-name": "青禾", "personality": {"system-prompt": "原来的青禾"}}}
    witness = {"readErrors": [], "matches": [{"uuid": BODY, "region": "world/entities/r.-1.-1.mca", "health": 20,
                "entityId": "minecraft:villager", "position": [-5, 63, -7]}]}
    profile = {"botanist": {"voice": "approved", "aliases": ["青禾"]}}
    rows = service_rows("test", defs, witness, profile, {"approved"})
    roster = ResidentRoster.model_validate({"schema": 1, "residents": rows})
    assert roster.residents[0].body.resident_id == "botanist"
    assert roster.residents[0].body.uuid == BODY
    assert roster.residents[0].character_id != BODY
    assert "walk" not in roster.residents[0].capabilities
    assert rows == service_rows("test", defs, witness, profile, {"approved"})
    witness["matches"][0]["position"][0] = 100
    with pytest.raises(ValueError, match="fixed post"):
        service_rows("test", defs, witness, profile, {"approved"})
