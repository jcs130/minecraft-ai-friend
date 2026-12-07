"""Prewarm only the bundled authored resident lines through a local voice worker."""

from __future__ import annotations

import argparse
import http.client
import io
import json
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from agent_mc_harness.resident_lines import Library
from agent_mc_harness.resident_roster import ResidentRoster
from agent_mc_harness.villager_service import read_token, strict_json

LINES = Path(__file__).with_name("resident-lines.zh-CN.json")
MAX_AUDIO = 4 * 1024 * 1024
CACHE_COUNTERS = ("residentAudioHit", "residentAudioStored")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def loopback_origin(raw: str) -> str:
    url = urlsplit(raw)
    if (
        url.scheme != "http"
        or url.hostname not in ("127.0.0.1", "::1")
        or not url.port
        or url.username is not None
        or url.password is not None
        or url.path not in ("", "/")
        or url.query
        or url.fragment
    ):
        raise ValueError("voice URL must be a numeric HTTP loopback origin with an explicit port")
    host = "[::1]" if url.hostname == "::1" else url.hostname
    return f"http://{host}:{url.port}"


def request(opener, origin, token, route, *, media=None):
    headers = {"Authorization": "Bearer " + token}
    if media is not None:
        headers["Content-Type"] = "application/json"
    message = urllib.request.Request(
        origin + route, data=json.dumps(media, ensure_ascii=False).encode() if media is not None else None,
        headers=headers,
    )
    try:
        with opener.open(message, timeout=100 if media is not None else 5) as response:
            content_type = response.headers.get_content_type()
            limit = MAX_AUDIO if media is not None else 8192
            body = response.read(limit + 1)
    except urllib.error.HTTPError as error:
        error.close()
        raise ValueError(f"{route} returned HTTP {error.code}") from None
    except (OSError, http.client.HTTPException) as error:
        raise ValueError(f"{route} failed ({type(error).__name__})") from None
    if len(body) > limit:
        raise ValueError(f"{route} response exceeded its size limit")
    return content_type, body


def audio_counts(opener, origin, token):
    content_type, body = request(opener, origin, token, "/health")
    report = strict_json(body) if content_type == "application/json" else None
    if (
        not isinstance(report, dict)
        or report.get("ok") is not True
        or type(report.get("residentAudioSchema")) is not int
        or report["residentAudioSchema"] != 1
    ):
        raise ValueError("voice worker does not advertise resident audio schema 1")
    counts = report.get("counts")
    if not isinstance(counts, dict) or any(type(counts.get(key)) is not int or counts[key] < 0 for key in CACHE_COUNTERS):
        raise ValueError("voice worker returned invalid resident audio counters")
    return {key: counts[key] for key in CACHE_COUNTERS}


def verify_wav(content_type: str, body: bytes) -> None:
    if content_type != "audio/wav":
        raise ValueError("voice worker did not return WAV audio")
    try:
        with wave.open(io.BytesIO(body), "rb") as wav:
            frames = wav.getnframes()
            if (
                (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 48000)
                or not 4800 <= frames <= 30 * 48000
                or len(wav.readframes(frames)) != 2 * frames
            ):
                raise ValueError("voice worker must return complete 48 kHz mono PCM16 WAV")
    except (wave.Error, EOFError):
        raise ValueError("voice worker returned invalid WAV") from None


def prewarm(roster_path, token_path, voice_url, resident_id, limit, delay):
    origin = loopback_origin(voice_url)
    roster = ResidentRoster.model_validate(strict_json(roster_path.read_bytes()))
    residents = {row.body.resident_id: row for row in roster.residents}
    library = Library.read(LINES, set(residents))
    if resident_id is not None and resident_id not in library.residents:
        raise ValueError("resident has no bundled lines")
    entries = [
        (key, residents[key], line)
        for key, lines in library.residents.items()
        if resident_id is None or key == resident_id
        for line in lines
    ][:limit]
    if not entries or any("nearby_voice" not in resident.capabilities for _, resident, _ in entries):
        raise ValueError("expected authored lines from residents with nearby voice")

    token = read_token(str(token_path), "QIANDENG_VOICE_TOKEN")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    before = audio_counts(opener, origin, token)
    after = before
    for index, (key, resident, line) in enumerate(entries):
        request_id = str(uuid4())
        try:
            media = {
                "actor": resident.body.uuid, "requestId": request_id,
                "voice": resident.voice, "text": line.text, "reuseResidentAudio": True,
            }
            verify_wav(*request(opener, origin, token, "/v1/tts", media=media))
            if index == 0:
                after = audio_counts(opener, origin, token)
                if sum(after.values()) <= sum(before.values()):
                    raise ValueError("first WAV did not register a resident cache hit or store")
        except ValueError as error:
            raise ValueError(f"stopped at {key}/{line.intent}, request {request_id}: {error}") from None
        if index + 1 < len(entries):
            time.sleep(delay)
    if len(entries) > 1:
        after = audio_counts(opener, origin, token)
    changes = {key: after[key] - before[key] for key in CACHE_COUNTERS}
    if min(changes.values()) < 0 or sum(changes.values()) < len(entries):
        raise ValueError("voice worker counters did not account for all completed WAVs")
    return {"lines": len(entries), "residents": len({key for key, _, _ in entries}),
            "workerCounterDelta": changes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--roster", type=Path, required=True)
    parser.add_argument("--token-file", type=Path, required=True)
    parser.add_argument("--voice-url", default="http://127.0.0.1:8857")
    parser.add_argument("--resident", help="only prewarm this canonical resident ID")
    parser.add_argument("--limit", type=int, default=256, help="prewarm at most this many lines (1–256)")
    parser.add_argument("--delay", type=float, default=0.25, help="seconds between TTS requests (0–5)")
    args = parser.parse_args()
    if not 1 <= args.limit <= 256 or not 0 <= args.delay <= 5:
        parser.error("limit must be 1–256 and delay must be 0–5 seconds")
    try:
        result = prewarm(args.roster, args.token_file, args.voice_url, args.resident, args.limit, args.delay)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
