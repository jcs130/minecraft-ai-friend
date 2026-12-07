"""Canonical registered residents shared by model and game adapters."""

from __future__ import annotations

import re
import unicodedata
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, FiniteFloat, model_validator

Driver = Literal["hosted_villager", "folkways_native", "service_villager"]
Capability = Literal["observe", "dialogue", "nearby_voice", "receipts", "walk", "stop", "native_routine"]
COMMON_CAPABILITIES: frozenset[Capability] = frozenset({"observe", "dialogue", "nearby_voice", "receipts"})
DRIVER_CAPABILITIES: dict[Driver, frozenset[Capability]] = {
    "hosted_villager": COMMON_CAPABILITIES | {"walk", "stop"},
    "folkways_native": COMMON_CAPABILITIES | {"native_routine"},
    "service_villager": COMMON_CAPABILITIES,
}


def canonical_uuid(value: str) -> str:
    parsed = UUID(value)
    if not parsed.int or str(parsed) != value:
        raise ValueError("expected a canonical non-nil UUID")
    return value


def label(value: str) -> str:
    if value != value.strip() or any(unicodedata.category(char).startswith("C") or char == "§" for char in value):
        raise ValueError("invalid resident label")
    return value


def label_key(value: str) -> str:
    return unicodedata.normalize("NFKC", label(value)).casefold()


def persona(value: str) -> str:
    if not value.strip() or any(unicodedata.category(char).startswith("C") and char not in "\n\r\t" for char in value):
        raise ValueError("invalid resident personality")
    return value


UuidString = Annotated[str, Field(strict=True), AfterValidator(canonical_uuid)]
StableId = Annotated[str, Field(strict=True, pattern=r"^[a-z][a-z0-9_-]{0,47}$")]
ResourceId = Annotated[str, Field(strict=True, pattern=r"^[a-z0-9_.-]+:[a-z0-9_./-]+$")]
Label = Annotated[str, Field(strict=True, min_length=1, max_length=64), AfterValidator(label)]
ProfileId = Annotated[str, Field(strict=True, pattern=r"^[A-Za-z0-9_.-]{1,96}$")]
SkinId = Annotated[str, Field(strict=True, pattern=r"^[a-z0-9_]{1,48}$")]
Personality = Annotated[str, Field(strict=True, min_length=1, max_length=4000), AfterValidator(persona)]


class StrictRosterModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ResidentAliases(StrictRosterModel):
    text: tuple[Label, ...] = Field(default=(), max_length=16)
    spoken: tuple[Label, ...] = Field(default=(), max_length=16)

    @model_validator(mode="after")
    def unambiguous(self) -> ResidentAliases:
        for channel in (self.text, self.spoken):
            normalized = [label_key(value) for value in channel]
            if any(re.search(r"[/@!]", value) for value in normalized) or len(normalized) != len(set(normalized)):
                raise ValueError("invalid or duplicate resident alias")
        return self


class ResidentBody(StrictRosterModel):
    kind: Literal["villager", "folkways"]
    resident_id: StableId = Field(alias="residentId")
    uuid: UuidString
    world: ResourceId | None = None
    colony_id: UuidString | None = Field(default=None, alias="colonyId")
    anchor: tuple[FiniteFloat, FiniteFloat, FiniteFloat] | None = None


class ResidentAppearance(StrictRosterModel):
    skin: SkinId


class Resident(StrictRosterModel):
    character_id: UuidString = Field(alias="characterId")
    display_name: Label = Field(alias="displayName")
    personality: Personality
    voice: ProfileId
    voice_range: int = Field(default=8, strict=True, ge=1, le=16, alias="voiceRange")
    aliases: ResidentAliases = Field(default_factory=ResidentAliases)
    body: ResidentBody
    driver: Driver
    capabilities: tuple[Capability, ...] = Field(min_length=1)
    appearance: ResidentAppearance | None = None

    @model_validator(mode="after")
    def driver_boundary(self) -> Resident:
        capabilities = frozenset(self.capabilities)
        if len(self.capabilities) != len(capabilities) or not capabilities <= DRIVER_CAPABILITIES[self.driver]:
            raise ValueError("capabilities exceed the resident driver")
        if "nearby_voice" in capabilities and "dialogue" not in capabilities:
            raise ValueError("nearby voice requires dialogue")
        expected_kind = "folkways" if self.driver == "folkways_native" else "villager"
        if self.body.kind != expected_kind:
            raise ValueError("resident body kind does not match driver")
        if self.driver != "hosted_villager" and self.voice_range > 8:
            raise ValueError("this resident driver only accepts local dialogue within eight blocks")
        if self.driver == "folkways_native":
            if self.body.world is None or self.body.colony_id is None:
                raise ValueError("Folkways binding requires an original world and colony")
        elif self.body.colony_id is not None:
            raise ValueError("a villager binding cannot claim a Folkways colony")
        if self.driver == "service_villager" and (self.body.world is None or self.body.anchor is None):
            raise ValueError("service resident binding requires the original world and fixed anchor")
        return self


class ResidentRoster(StrictRosterModel):
    schema_version: Literal[1] = Field(alias="schema")
    residents: tuple[Resident, ...] = Field(min_length=1, max_length=2048)

    @model_validator(mode="after")
    def unique_bindings(self) -> ResidentRoster:
        chars: set[str] = set()
        bodies: dict[str, str] = {}
        ids: set[str] = set()
        names: dict[str, str] = {}
        for resident in self.residents:
            character, body = resident.character_id, resident.body
            if character in chars or body.uuid in bodies or body.resident_id in ids:
                raise ValueError("duplicate resident character, entity or catalog ID")
            chars.add(character)
            bodies[body.uuid] = character
            ids.add(body.resident_id)
            for value in (resident.display_name, *resident.aliases.text, *resident.aliases.spoken):
                key = label_key(value)
                if names.setdefault(key, character) != character:
                    raise ValueError("resident aliases collide")
        if any(body in chars and body != owner for body, owner in bodies.items()):
            raise ValueError("resident body is another character's ID")
        return self
