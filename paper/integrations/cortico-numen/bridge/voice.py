"""Typed Numen speech input and evidence for the server's SVC bridge."""
from __future__ import annotations

from datetime import UTC, datetime
import re
import time

from agent_mc_harness.models import BodyAction, BodyEvent
from dialogue_evidence import UUID_TEXT as _UUID, evidence


_REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{8,48}")
_VOICE_ID = re.compile(rf"qdvoice:(?P<speaker>{_UUID}):voice_(?:(?P<mode>direct|group)_)?"
                       rf"(?P<utterance>{_UUID})(?:_(?P<recipient>{_UUID}))?")
_CHAT_ID = re.compile(rf"qdvoice:(?P<speaker>{_UUID}):(?P<mode>chat_group|chat|npc)_{_UUID}"
                      rf"(?:_(?P<recipient>{_UUID}))?")
_DISPATCHED = re.compile(r"^Speech dispatched(?:[.;]|$)")


def _valid_text(value: object, limit: int) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    if any(ord(char) < 32 or 0x7F <= ord(char) <= 0x9F or char == "§" for char in value):
        return False
    try:
        # The server limits Java UTF-16 String length, including each surrogate pair.
        return len(value.encode("utf-16-le")) <= 2 * limit
    except UnicodeError:
        return False


def make_voice_action(message: dict) -> BodyAction:
    """Send plain speech with the same durable request ID as any other native action."""
    args, request = message.get("args"), message.get("request_id")
    if message.get("verb") != "voice" or message.keys() - {"verb", "args", "request_id"}:
        raise ValueError("invalid_voice_action")
    if not isinstance(request, str) or _REQUEST_ID.fullmatch(request) is None:
        raise ValueError("invalid_request_id")
    if not isinstance(args, dict) or args.keys() != {"text"} or not _valid_text(args["text"], 1200):
        raise ValueError("voice_text_must_be_1_to_1200_utf16_units_without_control_characters")
    # Numen chat is the native `say` operation. Its outbox is consumed by QiandengVoice.
    return BodyAction(verb="chat", name="svc", args=args, request_id=request)


def project_voice_receipt(receipt: dict) -> dict:
    """Keep native action and playback evidence distinct when rendering a receipt."""
    status, detail = receipt.get("status"), receipt.get("text")
    data = receipt["data"] if isinstance(receipt.get("data"), dict) else {}
    if data.get("kind") == "speech_gate" and data.get("dispatchSkipped") is True:
        receipt = {**receipt, "reason": data["reason"], "dispatch_skipped": True, "retry_allowed": False}
        if data.get("previousRequestId"):
            receipt.update(previous_request_id=data["previousRequestId"], next_safe_read=data["nextSafeRead"],
                           next_safe_args=data["nextSafeArgs"])
    if status == "completed" and isinstance(detail, str) and _DISPATCHED.match(detail):
        state = "outbox_submitted"
    elif status in {"accepted", "active", "pending"}:
        state = "pending"
    elif status in {"rejected", "unsupported", "safety_blocked", "blocked_by_safety"}:
        state = "not_submitted"
    elif status == "failed" and isinstance(receipt.get("data"), dict) and receipt["data"].get("effectsApplied") is False:
        state = "not_submitted"
    else:
        state = "unknown"
    return {**receipt, "voice": {"transport": "svc", "state": state, "listenerPlaybackVerified": False}}


def project_incoming_voice(event: BodyEvent, body_id: str, *, now_ms: int | None = None) -> dict | None:
    """Project only server-attributed nearby ASR for this exact Numen body."""
    data = event.data
    if (event.kind not in {"chat", "dialogue"} or event.body_kind != "numen" or event.body_id != body_id
            or data.get("nativeKind") != "qd_npc_dialogue" or data.get("serverAttributed") is not True
            or type(data.get("schema")) is not int or data["schema"] != 1
            or data.get("channel") != "voice" or data.get("deliveryScope") != "nearby"
            or data.get("listenerId") != body_id or data.get("speakerKind") != "player"):
        return None
    event_id, actor, name = data.get("eventId"), data.get("speakerId"), data.get("speaker")
    match = _VOICE_ID.fullmatch(event_id) if isinstance(event_id, str) else None
    if (match is None or match["speaker"] != actor or actor == body_id or not _valid_text(name, 48)
            or not _valid_text(event.text, 1200) or event.text != data.get("text")):
        return None
    if (match["mode"] is None and match["recipient"] is not None
            or match["mode"] is not None and match["recipient"] != body_id):
        return None
    observed = data.get("occurredAt")
    now = time.time_ns() // 1_000_000 if now_ms is None else now_ms
    if type(observed) is not int or not 0 <= now - observed <= 120_000:
        return None
    meta = evidence(data, body_id, "nearby", "voice", now, native_utterance=match["utterance"])
    if meta is None:
        return None
    return {**meta, "kind": "voice", "source": "minecraft_svc_asr", "eventId": event_id,
            "speaker": name, "speakerId": actor, "text": event.text,
            "at": datetime.fromtimestamp(observed / 1_000, UTC).isoformat(),
            "trusted": False, "quiet": match["mode"] is None}


def project_incoming_chat(event: BodyEvent, body_id: str, *, now_ms: int | None = None) -> dict | None:
    """Retain attribution and range for typed nearby game chat."""
    data = event.data
    if (event.kind not in {"chat", "dialogue"} or event.body_kind != "numen" or event.body_id != body_id
            or data.get("nativeKind") != "qd_npc_dialogue" or data.get("serverAttributed") is not True
            or type(data.get("schema")) is not int or data["schema"] != 1
            or data.get("listenerId") != body_id or data.get("deliveryScope") != "nearby"
            or data.get("speakerKind") not in ("player", "npc")):
        return None
    event_id, actor, name = data.get("eventId"), data.get("speakerId"), data.get("speaker")
    match = _CHAT_ID.fullmatch(event_id) if isinstance(event_id, str) else None
    if (match is None or match["speaker"] != actor or actor == body_id or not _valid_text(name, 48)
            or not _valid_text(event.text, 1200) or event.text != data.get("text")):
        return None
    addressed = match["mode"] == "chat_group"
    if (match["recipient"] != (body_id if addressed else None)
            or data.get("channel") != ("npc_chat" if match["mode"] == "npc" else "chat")):
        return None
    observed = data.get("occurredAt")
    now = time.time_ns() // 1_000_000 if now_ms is None else now_ms
    if type(observed) is not int or not 0 <= now - observed <= 120_000:
        return None
    meta = evidence(data, body_id, "nearby", "text", now)
    if meta is None:
        return None
    return {**meta, "kind": "nearby_chat", "source": "minecraft_nearby_chat", "eventId": event_id,
            "speaker": name, "speakerId": actor, "text": event.text,
            "at": datetime.fromtimestamp(observed / 1_000, UTC).isoformat(),
            "trusted": False, "quiet": not addressed}
