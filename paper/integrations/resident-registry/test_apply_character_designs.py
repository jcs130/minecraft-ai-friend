import pytest
from agent_mc_harness.resident_roster import ResidentRoster
from apply_character_designs import CharacterDesigns, ReviewedVoices, apply_designs


def source() -> ResidentRoster:
    return ResidentRoster.model_validate(
        {
            "schema": 1,
            "residents": [
                {
                    "characterId": "00000000-0000-4000-8000-000000000001",
                    "displayName": "青石",
                    "personality": "旧人设。",
                    "voice": "previous-voice",
                    "voiceRange": 8,
                    "aliases": {"text": ["石叔"], "spoken": ["青石"]},
                    "body": {
                        "kind": "villager",
                        "residentId": "example-resident",
                        "uuid": "00000000-0000-4000-8000-000000000002",
                        "world": "minecraft:overworld",
                        "anchor": [0, 64, 1],
                    },
                    "driver": "service_villager",
                    "capabilities": ["observe", "dialogue", "nearby_voice", "receipts"],
                }
            ],
        }
    )


def design(**changes) -> dict:
    return {
        "residentId": "example-resident",
        "gender": "male",
        "ageBand": "middle_aged",
        "role": "石桥向导",
        "personality": "擅长用桥头地标指路。只给经过核实的交通指引。",
        "voiceDirection": "沉稳，语速适中，先说目的地",
        "voice": "verified-voice",
    } | changes


def catalogue(*rows) -> ReviewedVoices:
    return ReviewedVoices.model_validate(
        {"schema": 1, "voices": rows or [{"id": "verified-voice", "gender": "male"}]}
    )


def apply(*rows, voices=None):
    return apply_designs(
        source(),
        CharacterDesigns.model_validate({"schema": 1, "characters": rows}),
        voices or catalogue(),
    )


def test_changes_only_character_instructions_and_voice():
    original = source().residents[0]
    updated = apply(design()).residents[0]
    assert updated.model_dump(exclude={"voice", "personality"}) == original.model_dump(
        exclude={"voice", "personality"}
    )
    assert updated.voice == "verified-voice"
    assert "石桥向导，中年男性" in updated.personality
    assert "先说目的地" in updated.personality


@pytest.mark.parametrize(
    "rows", [(design(), design()), (design(residentId="another-resident"),)]
)
def test_rejects_ambiguous_or_unmatched_assignments(rows):
    with pytest.raises(ValueError, match="duplicate resident|design coverage"):
        apply(*rows)


@pytest.mark.parametrize(
    "voice",
    [
        {"id": "verified-voice", "gender": "female"},
        {"id": "a-different-voice", "gender": "male"},
    ],
)
def test_rejects_wrong_gender_or_unknown_voice(voice):
    with pytest.raises(ValueError, match="absent or has the wrong gender"):
        apply(design(), voices=catalogue(voice))
