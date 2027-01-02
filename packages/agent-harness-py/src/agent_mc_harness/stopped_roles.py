"""Offline, digest-pinned holds for dynamically discovered companions.

Never infer an operator hold from an absent roster entry or an external lease.
The snapshot is immutable for the lifetime of this service.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from .guide_roles import guide_identity


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate_stopped_role_key")
    return result


def _uuid(value):
    if isinstance(value, str):
        key = UUID(value)
        if key.int and str(key) == value:
            return key
    raise ValueError("invalid_stopped_role_uuid")


@dataclass(frozen=True)
class StoppedRole:
    id: str
    body: UUID
    character: UUID
    owner: UUID

    @classmethod
    def parse(cls, server_id, row):
        if (not isinstance(row, dict) or set(row) != {"id", "bodyId", "characterId", "ownerId"}
                or not isinstance(row["id"], str)):
            raise ValueError("invalid_stopped_role")
        body, character, owner = map(_uuid, (row["bodyId"], row["characterId"], row["ownerId"]))
        expected = guide_identity(server_id, owner, body, owner_keyed=row["id"].startswith("guide_"))
        if body == owner or (row["id"], character) != expected:
            raise ValueError("stopped_role_identity_mismatch")
        return cls(row["id"], body, character, owner)


class StoppedRoles:
    def __init__(self, path, digest, rows):
        self.path, self.digest = path, digest
        self.by_id = {r.id: r for r in rows}
        self.bodies = {r.body for r in rows}
        self.characters = {r.character for r in rows}
        if not len(rows) == len(self.by_id) == len(self.bodies) == len(self.characters):
            raise ValueError("duplicate_stopped_role")

    @classmethod
    def load(cls, state: Path, settings: dict):
        path = state / "stopped-roles.json"
        if "stoppedRolesSha256" not in settings:
            try:
                path.lstat()
            except FileNotFoundError:
                return None
            raise ValueError("unreviewed_stopped_roles")
        digest = settings["stoppedRolesSha256"]
        if not isinstance(digest, str) or not re.fullmatch("[a-f0-9]{64}", digest):
            raise ValueError("invalid_stopped_roles_pin")
        raw = path.read_bytes()
        if sha256(raw).hexdigest() != digest:
            raise ValueError("stopped_roles_digest_mismatch")
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
        if (not isinstance(data, dict) or set(data) != {"schema", "serverId", "roles"}
                or type(data["schema"]) is not int or data["schema"] != 1
                or not isinstance(data["serverId"], str) or not data["serverId"].strip()
                or data["serverId"] != settings["serverId"] or not isinstance(data["roles"], list)):
            raise ValueError("invalid_stopped_roles")
        return cls(path, digest, [StoppedRole.parse(data["serverId"], row) for row in data["roles"]])

    def matches(self, role):
        return (role.id in self.by_id or role.body_id in self.bodies or role.character_id in self.characters
                or not self.bodies.isdisjoint(role.social_previous_bodies))

    def require_available(self, role):
        if self.matches(role):
            raise ValueError("stopped_role_reserved")

    def eligible(self, online):
        allowed = {}
        conflict = False
        for key, role in online.items():
            if not self.matches(role):
                allowed[key] = role
            elif self.by_id.get(key) != StoppedRole(role.id, role.body_id, role.character_id, role.owner_id):
                conflict = True
        return allowed, "conflict" if conflict else "verified"

    def intact(self):
        try:
            return sha256(self.path.read_bytes()).hexdigest() == self.digest
        except OSError:
            return False

    def summary(self, status):
        return {"schema": 1, "sha256": self.digest, "count": len(self.by_id),
                "status": status if self.intact() else "unavailable"}
