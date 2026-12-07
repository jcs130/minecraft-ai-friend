"""Build the live roster from reviewed characters and the installed voice catalogue."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Literal

from agent_mc_harness.resident_roster import (
    Label,
    Personality,
    ProfileId,
    ResidentRoster,
    StableId,
    StrictRosterModel,
)
from pydantic import Field

Gender = Literal["female", "male"]
AGE_LABELS = {
    "young_adult": "青年",
    "adult": "成年",
    "middle_aged": "中年",
    "older_adult": "年长",
}


class CharacterDesign(StrictRosterModel):
    resident_id: StableId = Field(alias="residentId")
    gender: Gender
    age_band: Literal["young_adult", "adult", "middle_aged", "older_adult"] = Field(
        alias="ageBand"
    )
    role: Label
    personality: Personality
    voice_direction: Label = Field(alias="voiceDirection")
    voice: ProfileId

    def instructions(self) -> str:
        gender = {"female": "女性", "male": "男性"}[self.gender]
        return (
            f"身份：{self.role}，{AGE_LABELS[self.age_band]}{gender}。\n"
            f"{self.personality}\n"
            f"说话方式：{self.voice_direction}。答复优先一句，通常控制在 38 个汉字以内。"
        )


class CharacterDesigns(StrictRosterModel):
    schema_version: Literal[1] = Field(alias="schema")
    characters: tuple[CharacterDesign, ...] = Field(min_length=1, max_length=2048)


class ReviewedVoice(StrictRosterModel):
    id: ProfileId
    gender: Gender


class ReviewedVoices(StrictRosterModel):
    schema_version: Literal[1] = Field(alias="schema")
    voices: tuple[ReviewedVoice, ...] = Field(min_length=1, max_length=2048)


def apply_designs(
    original: ResidentRoster, designs: CharacterDesigns, voices: ReviewedVoices
) -> ResidentRoster:
    design_by_id = {design.resident_id: design for design in designs.characters}
    if len(design_by_id) != len(designs.characters):
        raise ValueError("duplicate resident design")
    ids = {resident.body.resident_id for resident in original.residents}
    missing, unknown = ids - design_by_id.keys(), design_by_id.keys() - ids
    if missing or unknown:
        raise ValueError(
            f"design coverage differs: missing={sorted(missing)}, unknown={sorted(unknown)}"
        )
    voice_by_id = {voice.id: voice.gender for voice in voices.voices}
    if len(voice_by_id) != len(voices.voices):
        raise ValueError("duplicate reviewed voice ID")
    updated = original.model_dump(by_alias=True, exclude_none=True, mode="json")
    for row in updated["residents"]:
        design = design_by_id[row["body"]["residentId"]]
        assigned_gender = voice_by_id.get(design.voice)
        if assigned_gender != design.gender:
            raise ValueError(
                f"{design.resident_id}: voice is absent or has the wrong gender"
            )
        row.update(personality=design.instructions(), voice=design.voice)
    return ResidentRoster.model_validate(updated)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("roster", "designs", "voices", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    original = ResidentRoster.model_validate_json(args.roster.read_bytes())
    designs = CharacterDesigns.model_validate_json(args.designs.read_bytes())
    voices = ReviewedVoices.model_validate_json(args.voices.read_bytes())
    result = apply_designs(original, designs, voices)
    with args.output.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(
            result.model_dump(by_alias=True, exclude_none=True, mode="json"),
            stream,
            ensure_ascii=False,
            indent=2,
        )
        stream.write("\n")
    print(
        json.dumps(
            {
                "residents": len(result.residents),
                "voices": len({row.voice for row in result.residents}),
            }
        )
    )


if __name__ == "__main__":
    main()
