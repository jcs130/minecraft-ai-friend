"""Deliver body-scoped QiandengVoice conversations through the fenced controller."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
import json
import os
from pathlib import Path
import tempfile
import time
from uuid import UUID

from dialogue_evidence import evidence


WINDOW_MS = 120_000
MAX_FILE_BYTES = 8_192
MAX_PENDING = 32
MAX_PER_SCAN = 4
MODES = ("native", "text", "speech")
SCOPES = ("private", "public", "nearby")
VOICE_STATES = ("sent", "failed", "skipped", "cancelled", "unknown", "unavailable")


def _now_ms() -> int:
    return time.time_ns() // 1_000_000


def _uuid(value: object) -> bool:
    if not isinstance(value, str) or len(value) != 36:
        return False
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def _plain(value: object, limit: int) -> bool:
    return (isinstance(value, str) and 1 <= len(value) <= limit and bool(value.strip())
            and value.isprintable() and "§" not in value)


def _read(path: Path) -> dict | None:
    try:
        if path.is_symlink() or not path.is_file():
            return None
        with path.open("rb") as stream:
            data = stream.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            return None
        row = json.loads(data.decode("utf-8"))
    except (OSError, UnicodeError, ValueError, RecursionError):
        return None
    return row if isinstance(row, dict) else None


@dataclass(frozen=True)
class _Request:
    request_id: str
    body_id: str
    speaker_id: str
    speaker: str
    scope: str
    medium: str
    text: str
    modes: tuple[str, ...]
    at_ms: int
    evidence: dict

    @property
    def window_start(self) -> int:
        # The original capture can be older than the order. Keep both timestamps.
        return min(self.at_ms, self.evidence.get("occurredAt", self.at_ms))

    def event(self) -> dict:
        return {**self.evidence, "kind": "social_dialogue", "source": "minecraft_social", "eventId": self.request_id,
                "speakerId": self.speaker_id, "speaker": self.speaker, "text": self.text,
                "scope": self.scope, "medium": self.medium, "replyModes": list(self.modes),
                "at": datetime.fromtimestamp(self.at_ms / 1_000, UTC).isoformat(), "trusted": False}

    def identity(self) -> dict:
        return {"schemaVersion": 1, "id": self.request_id, "maidId": self.body_id,
                "speakerId": self.speaker_id, "channel": self.scope}


class SocialDialogue:
    def __init__(self, spool_directory: Path | str, body_id: str, *, owns_body: Callable[[], bool],
                 started_at_ms: int | None = None):
        self.directory = Path(spool_directory)
        if not _uuid(body_id) or self.directory.name != body_id or not self.directory.is_absolute():
            raise ValueError("invalid_social_dialogue_scope")
        self.body_id = body_id
        self.owns_body = owns_body
        self.started_at_ms = _now_ms() - WINDOW_MS if started_at_ms is None else started_at_ms
        self._offered: dict[str, _Request] = {}

    def _file(self, request_id: str, suffix: str) -> Path:
        return self.directory / f"{request_id}-{suffix}.json"

    def _ready(self) -> bool:
        return self.owns_body() and not self.directory.is_symlink() and self.directory.is_dir()

    def _fresh(self, at_ms: int, now: int) -> bool:
        return self.started_at_ms <= at_ms and 0 <= now - at_ms <= WINDOW_MS

    def _request(self, request_id: str, now: int, *, require_fresh: bool = True) -> _Request | None:
        if not _uuid(request_id):
            return None
        row = _read(self._file(request_id, "request"))
        if (row is None or type(row.get("schemaVersion")) is not int or row["schemaVersion"] != 1
                or row.get("kind") != "social_dialogue" or row.get("status") != "accepted"
                or row.get("id") != request_id or row.get("maidId") != self.body_id):
            return None
        actor, speaker = row.get("speakerId"), row.get("speakerName")
        scope, medium, message, at_ms = row.get("channel"), row.get("medium", "text"), row.get("message"), row.get("at")
        choices = row.get("replyModes", ["native"])
        if (not _uuid(actor) or actor == self.body_id or not _plain(speaker, 48) or not _plain(message, 400)
                or scope not in SCOPES or medium not in ("text", "voice") or type(at_ms) is not int or not 0 < at_ms <= now
                or not isinstance(choices, list) or not 1 <= len(choices) <= 3
                or any(mode not in MODES for mode in choices)):
            return None
        meta = evidence(row, self.body_id, scope, medium, now)
        if meta is None:
            return None
        request = _Request(request_id, self.body_id, actor, speaker, scope, medium, message,
                           tuple(mode for mode in MODES if mode in choices), at_ms, meta)
        return request if not require_fresh or self._fresh(request.window_start, now) else None

    def scan(self) -> tuple[dict, ...]:
        if not self._ready():
            return ()
        now = _now_ms()
        self._offered = {key: row for key, row in self._offered.items() if self._fresh(row.window_start, now)}
        limit = min(MAX_PER_SCAN, MAX_PENDING - len(self._offered))
        if limit <= 0:
            return ()
        pending = []
        try:
            for path in self.directory.glob("*-request.json"):
                request_id = path.name.removesuffix("-request.json")
                if request_id in self._offered:
                    continue
                try:
                    recent = path.stat().st_mtime_ns // 1_000_000 >= now - WINDOW_MS
                except OSError:
                    continue
                if not recent:
                    continue
                row = self._request(request_id, now)
                if row is not None and not any(self._file(request_id, suffix).exists()
                                               for suffix in ("answer", "sending", "result")):
                    pending.append(row)
        except OSError:
            return ()
        if not self._ready():
            return ()
        chosen = sorted(pending, key=lambda row: (row.at_ms, row.request_id))[:limit]
        self._offered.update((row.request_id, row) for row in chosen)
        return tuple(row.event() for row in chosen)

    @staticmethod
    def _state(request_id: str, status: str, *, reason: str | None = None, **fields) -> dict:
        row = {"requestId": request_id, "status": status, "terminal": status in
               ("answered", "failed", "silent", "expired", "rejected"), "retryable": False,
               "hearingVerified": False, **fields}
        if reason:
            row["reason"] = reason
        return row

    def _result(self, submitted: _Request) -> dict | None:
        result = _read(self._file(submitted.request_id, "result"))
        if result is None:
            return None
        status = result.get("status")
        if (type(result.get("schemaVersion")) is not int or result.get("kind") != "social_dialogue"
                or any(result.get(key) != value for key, value in submitted.identity().items())
                or any(result[key] != value for key, value in submitted.evidence.items() if key in result)
                or status not in ("answered", "failed", "silent")):
            return self._state(submitted.request_id, "unknown", reason="invalid_server_receipt")
        fields = {"scope": submitted.scope}
        if status == "answered":
            mode, captions = result.get("replyMode"), result.get("captionRecipients")
            if mode not in submitted.modes or type(captions) is not int or captions < 0 or (
                    submitted.scope == "private" and captions > 1):
                return self._state(submitted.request_id, "unknown", reason="invalid_server_receipt")
            fields.update(replyMode=mode, captionRecipients=captions)
            speech = result.get("speechRequestId")
            if _uuid(speech):
                voice = {"requestId": speech, "state": "submitted"}
                actual = result.get("voice")
                if isinstance(actual, dict) and actual.get("requestId") == speech and actual.get("state") in VOICE_STATES:
                    voice["state"] = actual["state"]
                    count = actual.get("packetOffers")
                    if type(count) is int and count >= 0:
                        voice["packetOffers"] = count
                fields["voice"] = voice
                fields["terminal"] = voice["state"] != "submitted"
        return self._state(submitted.request_id, status, **fields)

    def result(self, request_id: str) -> dict:
        if not _uuid(request_id):
            return self._state("", "rejected", reason="invalid_request_id")
        if not self._ready():
            return self._state(request_id, "unknown", reason="body_not_owned")
        now = _now_ms()
        row = self._offered.get(request_id) or self._request(request_id, now, require_fresh=False)
        if row is None:
            return self._state(request_id, "rejected", reason="conversation_not_offered")
        outcome = self._result(row)
        if outcome:
            return outcome
        any_submission = any(self._file(request_id, suffix).exists() for suffix in ("answer", "sending", "result"))
        if not self._fresh(row.window_start, now):
            status = "unknown" if any_submission else "expired"
            return self._state(request_id, status, reason="reply_window_elapsed")
        return self._state(request_id, "accepted" if any_submission else "awaiting_answer", scope=row.scope)

    def answer(self, request_id: str, reply: str | None, mode: str) -> dict:
        outcome = self.result(request_id)
        if outcome["status"] != "awaiting_answer":
            return outcome
        row = self._offered.get(request_id)
        if row is None:
            return self._state(request_id, "rejected", reason="conversation_not_offered")
        if mode == "silent" and reply in (None, ""):
            payload = {"status": "silent"}
        elif mode in row.modes and _plain(reply, 140):
            payload = {"status": "prepared", "reply": reply.strip(), "replyMode": mode}
        else:
            return self._state(request_id, "rejected", reason="invalid_reply_or_mode", availableModes=list(row.modes))
        # Retain the exact attributed speaker and audience captured by the game.
        # Publish a complete file without ever replacing a competing answer.
        if self._request(request_id, _now_ms()) != row:
            return self._state(request_id, "rejected", reason="conversation_changed_or_expired")
        path = self._file(request_id, "answer")
        encoded = json.dumps(row.identity() | payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        try:
            with tempfile.NamedTemporaryFile(dir=self.directory, prefix=".social-cortico-", delete=False) as file:
                temp = Path(file.name)
                try:
                    file.write(encoded)
                    file.flush()
                    os.fsync(file.fileno())
                except BaseException:
                    file.close()
                    temp.unlink(missing_ok=True)
                    raise
            try:
                if not self._ready():
                    return self._state(request_id, "unknown", reason="body_not_owned")
                if self._request(request_id, _now_ms()) != row:
                    return self._state(request_id, "rejected", reason="conversation_changed_or_expired")
                if any(self._file(request_id, suffix).exists() for suffix in ("sending", "result")):
                    return self.result(request_id)
                os.link(temp, path)
            finally:
                temp.unlink(missing_ok=True)
        except FileExistsError:
            return self.result(request_id)
        except OSError:
            return self._state(request_id, "unknown", reason="mailbox_write_unavailable")
        return self._state(request_id, "accepted", scope=row.scope)
