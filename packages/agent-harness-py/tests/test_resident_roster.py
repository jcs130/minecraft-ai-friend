from uuid import UUID

import pytest
from pydantic import ValidationError

from agent_mc_harness.resident_roster import DRIVER_CAPABILITIES, ResidentRoster


def resident(number=1, driver="hosted_villager"):
    body = {"kind": "villager", "residentId": f"resident-{number}", "uuid": str(UUID(int=10000 + number))}
    if driver == "folkways_native":
        body.update(kind="folkways", world="qiandengji:folkways_settlement", colonyId=str(UUID(int=20000)))
    elif driver == "service_villager":
        body.update(world="minecraft:overworld", anchor=[-5, 63, -8])
    return {
        "characterId": str(UUID(int=number)), "displayName": f"居民{number}", "personality": "根据实况回答。",
        "voice": "fixture-voice", "aliases": {"text": [f"NPC{number}"], "spoken": []},
        "body": body, "driver": driver, "capabilities": sorted(DRIVER_CAPABILITIES[driver]),
    }


def read(rows):
    return ResidentRoster.model_validate({"schema": 1, "residents": rows})


def test_all_three_drivers_use_the_same_schema_and_preserve_distinct_authority():
    hosted = resident()
    hosted["body"]["residentId"] = "a" * 48
    hosted["voiceRange"] = 16
    roster = read([hosted, resident(2, "folkways_native"), resident(3, "service_villager")])
    assert roster.residents[0].body.resident_id == "a" * 48
    assert roster.residents[0].voice_range == 16
    assert roster.residents[1].body.kind == "folkways"
    assert roster.residents[2].body.anchor == (-5, 63, -8)
    assert "walk" in roster.residents[0].capabilities
    assert "walk" not in roster.residents[2].capabilities
    assert read(roster.model_dump(mode="json", by_alias=True)["residents"]) == roster


@pytest.mark.parametrize("dup", ["character", "body", "id", "alias", "cross-identity"])
def test_ambiguous_resident_binding_is_rejected(dup):
    first, second = resident(), resident(2)
    if dup == "character":
        second["characterId"] = first["characterId"]
    elif dup == "body":
        second["body"]["uuid"] = first["body"]["uuid"]
    elif dup == "id":
        second["body"]["residentId"] = first["body"]["residentId"]
    elif dup == "alias":
        second["aliases"]["spoken"] = ["ＮＰＣ１"]
    else:
        second["body"]["uuid"] = first["characterId"]
    with pytest.raises(ValidationError):
        read([first, second])


@pytest.mark.parametrize("case", ["action", "world", "colony", "anchor", "range", "body-kind", "uuid", "unknown-private-field"])
def test_invalid_fields_cannot_gain_driver_authority(case):
    row = resident(2, "folkways_native") if case in {"world", "colony", "body-kind"} else resident(3, "service_villager")
    if case == "action":
        row["capabilities"].append("walk")
    elif case == "world":
        del row["body"]["world"]
    elif case == "colony":
        del row["body"]["colonyId"]
    elif case == "anchor":
        row["body"]["anchor"][0] = float("nan")
    elif case == "range":
        row["voiceRange"] = 9
    elif case == "body-kind":
        row["body"]["kind"] = "villager"
    elif case == "uuid":
        row["characterId"] = str(UUID(int=0))
    else:
        row["privateToken"] = "never belongs in the public registry"
    with pytest.raises(ValidationError):
        read([row])


def test_roster_supports_larger_resident_populations_without_a_legacy_voice_limit():
    roster = read([resident(number) for number in range(1, 513)])
    assert len(roster.residents) == 512
