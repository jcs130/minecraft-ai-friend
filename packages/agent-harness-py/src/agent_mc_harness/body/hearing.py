"""Project an authenticated server transcript on the *existing* body event.

Only native inbox adapters call this. Never parse a player's message as an
envelope. The payload stays in BodyEvent.text, with no audio or second wake.
"""
from __future__ import annotations

import re
import time
from collections import OrderedDict
from typing import Any

_UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
_VOICE = re.compile(rf"qdvoice:(?P<speaker>{_UUID}):(?P<mode>voice|voice_direct|voice_group|addressed_voice)_"
                    rf"(?P<utterance>{_UUID})(?:_(?P<recipient>{_UUID}))?")
_LEVEL = re.compile(r"[a-z0-9_.-]+:[a-z0-9_./-]+")


def native_transcript(row: dict[str, Any]) -> bool:
    """Opaque legacy event IDs keep their original observation semantics."""
    event = row.get("eventId")
    return row.get("channel") == "voice" and isinstance(event, str) and _VOICE.fullmatch(event) is not None


class ServerHearing:
    """One instance per native receiver. Direct and ambient copies share an utterance."""

    def __init__(self) -> None:
        self._seen: OrderedDict[tuple[str, str, str], None] = OrderedDict()

    def accept(self, row: dict[str, Any], *, listener: str, world: str | None,
               world_id: str | None = None) -> dict[str, Any] | None:
        event = row.get("eventId")
        match = _VOICE.fullmatch(event) if isinstance(event, str) else None
        if (not match or not isinstance(listener, str) or not re.fullmatch(_UUID, listener)
                or type(row.get("schema")) is not int or row["schema"] != 1
                or row.get("channel") != "voice" or row.get("deliveryScope") != "nearby"
                or row.get("listenerId") != listener or match["speaker"] == listener
                or match["recipient"] != (listener if match["mode"] != "voice" else None)
                or row.get("speakerId") != match["speaker"]
                or row.get("senderUuid", match["speaker"]) != match["speaker"]
                or row.get("speakerKind", "player") != "player"
                or row.get("trusted") is not False or row.get("recipientId") not in (None, listener)
                or not isinstance(row.get("text"), str) or not row["text"].strip()):
            return None

        observed = row.get("occurredAt")
        received = row.get("receivedAt")
        now = time.time_ns() // 1_000_000
        if (type(observed) is not int or type(received) is not int
                or not now - 120_000 <= observed <= received <= now):
            return None
        level, uid = row.get("world"), row.get("worldId")
        if (not isinstance(uid, str) or not re.fullmatch(_UUID, uid) or (world_id is None and not world)
                or (world_id is not None and world_id != uid)):
            return None
        # A display name or a dimension type is not an actual level key.
        level_key = level if isinstance(level, str) and _LEVEL.fullmatch(level) else None
        if level_key is None:
            if world_id is None:
                return None
        elif world is not None and level_key != world:
            return None

        key = (listener, match["speaker"], match["utterance"])
        if key in self._seen:
            return None
        self._seen[key] = None
        if len(self._seen) > 2048:
            self._seen.popitem(last=False)
        return {"channel": "nearby-voice", "transcript": True, "source": "server-transcript", "trusted": False,
                "speakerId": match["speaker"], "listenerId": listener, "eventId": event,
                "utteranceId": match["utterance"], "observedAt": observed,
                "worldId": uid, **({"worldKey": level_key} if level_key else {})}
