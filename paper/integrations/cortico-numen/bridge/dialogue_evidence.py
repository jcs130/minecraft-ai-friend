"""Whitelist the server's evidence separately from the words a player said."""
from __future__ import annotations

import re


UUID_TEXT = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
_WORLD = re.compile(r"[a-z0-9_.-]+:[a-z0-9_./-]+")
_CAPTURE = ("asrSource", "utteranceId", "captureStartedAt", "captureEndedAt")


def evidence(row: dict, listener: str, scope: str, medium: str, now: int, *,
             native_utterance: str | None = None) -> dict | None:
    """Called after checking the native listenerId or social maidId and speaker."""
    if row.get("listenerId", listener) != listener or row.get("deliveryScope", scope) != scope:
        return None
    if "speakerKind" in row and row["speakerKind"] not in ("player", "npc"):
        return None
    if medium == "voice" and (row.get("speakerKind", "player") != "player" or row.get("selfCaption", False) is not False):
        return None
    if "world" in row and (not isinstance(row["world"], str) or not _WORLD.fullmatch(row["world"])):
        return None
    if "worldId" in row and (not isinstance(row["worldId"], str) or not re.fullmatch(UUID_TEXT, row["worldId"])):
        return None
    times = [row[k] for k in ("occurredAt", "receivedAt") if k in row]
    if any(type(t) is not int or not 0 < t <= now for t in times) or times != sorted(times):
        return None
    out = dict(listenerId=listener, deliveryScope=scope, medium=medium, channel=row["channel"])
    out.update({k: row[k] for k in ("speakerKind", "occurredAt", "receivedAt", "world", "worldId") if k in row})
    if not any(k in row for k in _CAPTURE):
        # Old qdvoice IDs carry an utterance UUID. Old social request IDs do not.
        if native_utterance is not None:
            out["utteranceId"] = native_utterance
        return out

    uid, start, end = (row.get(k) for k in _CAPTURE[1:])
    if (medium != "voice" or scope != "nearby" or row.get("asrSource") != "svc_microphone"
            or row.get("speakerKind") != "player" or "world" not in row or "worldId" not in row
            or not isinstance(uid, str) or not re.fullmatch(UUID_TEXT, uid)
            or native_utterance is not None and uid != native_utterance
            or type(start) is not int or type(end) is not int or len(times) != 2
            or not times[0] == start <= end <= times[1]):
        return None
    out.update({k: row[k] for k in _CAPTURE})
    return out
