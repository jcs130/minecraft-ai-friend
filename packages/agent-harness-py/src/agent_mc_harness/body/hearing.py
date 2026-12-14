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
_ASR_FIELDS = ("utteranceId", "captureStartedAt", "captureEndedAt", "asrSource")


def native_transcript(row: dict[str, Any]) -> bool:
    """New evidence must not fall through to legacy dialogue on a malformed ID."""
    event = row.get("eventId")
    return any(key in row for key in _ASR_FIELDS) or (
        row.get("channel") == "voice" and isinstance(event, str) and _VOICE.fullmatch(event) is not None)


def _capture(row: dict[str, Any], utterance: str, observed: int, received: int) -> dict[str, Any] | None:
    """An explicit server stamp must agree with, never replace, the original event."""
    if not any(key in row for key in _ASR_FIELDS):
        return {}  # Original qdvoice transport, before capture metadata.
    started, ended = row.get("captureStartedAt"), row.get("captureEndedAt")
    if (row.get("utteranceId") != utterance or row.get("speakerKind") != "player"
            or row.get("asrSource") != "svc_microphone" or row.get("deliveryScope") != "nearby"
            or row.get("selfCaption", False) is not False or row.get("trusted", False) is not False
            or not isinstance(row.get("world"), str) or not _LEVEL.fullmatch(row["world"])
            or not isinstance(row.get("worldId"), str) or not re.fullmatch(_UUID, row["worldId"])
            or type(started) is not int or type(ended) is not int
            or not observed == started <= ended <= received):
        return None
    return {key: row[key] for key in (*_ASR_FIELDS, "speakerKind", "world", "worldId", "occurredAt", "receivedAt")}


def social_capture(row: dict[str, Any], listener: str, now: int) -> dict[str, Any] | None:
    """A social order is never a native inbox event. Only its own ID can be answered."""
    if not any(key in row for key in _ASR_FIELDS):
        return {}  # No utterance can be inferred from the ID on an old order.
    order, utterance, speaker = row.get("id"), row.get("utteranceId"), row.get("speakerId")
    observed, received, at = row.get("occurredAt"), row.get("receivedAt"), row.get("at")
    if (row.get("kind") != "social_dialogue" or row.get("status") != "accepted"
            or type(row.get("schemaVersion")) is not int or row["schemaVersion"] != 1
            or row.get("medium") != "voice" or row.get("channel") != "nearby"
            or row.get("maidId") != listener or row.get("listenerId") != listener or speaker == listener
            or not isinstance(utterance, str) or not re.fullmatch(_UUID, utterance)
            or any(not isinstance(v, str) or not re.fullmatch(_UUID, v) for v in (speaker, listener, order))
            or order == utterance or row.get("eventId", order) != order or row.get("conversationId", order) != order
            or type(observed) is not int or type(received) is not int or type(at) is not int
            or not now - 120_000 <= observed <= received <= at <= now):
        return None
    return _capture(row, utterance, observed, received)


class ServerHearing:
    """One instance per native receiver. Direct and ambient copies share an utterance."""

    def __init__(self) -> None:
        self._seen: OrderedDict[tuple[str, str, str, str, str], None] = OrderedDict()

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
                or row.get("selfCaption", False) is not False
                or row.get("trusted") is not False or row.get("recipientId") not in (None, listener)
                or not isinstance(row.get("text"), str) or not row["text"].strip()):
            return None

        observed = row.get("occurredAt")
        received = row.get("receivedAt")
        now = time.time_ns() // 1_000_000
        if (type(observed) is not int or type(received) is not int
                or not now - 120_000 <= observed <= received <= now):
            return None
        capture = _capture(row, match["utterance"], observed, received)
        if capture is None:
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

        # This receiver belongs to one server. Keep the actual level and
        # listener distinct while coalescing aliases of the same utterance.
        key = (uid, level_key or "", listener, match["speaker"], match["utterance"])
        if key in self._seen:
            return None
        self._seen[key] = None
        if len(self._seen) > 2048:
            self._seen.popitem(last=False)
        return {"channel": "nearby-voice", "transcript": True, "source": "server-transcript", "trusted": False,
                "speakerId": match["speaker"], "listenerId": listener, "eventId": event,
                "utteranceId": match["utterance"], "observedAt": observed,
                "worldId": uid, **({"worldKey": level_key} if level_key else {}), **capture}
