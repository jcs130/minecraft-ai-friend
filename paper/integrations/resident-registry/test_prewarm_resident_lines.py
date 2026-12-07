"""Check prewarm against a temporary loopback media service."""

import io
import json
import tempfile
import threading
import unittest
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import UUID, uuid4

from prewarm_resident_lines import LINES, loopback_origin, prewarm

TOKEN = "synthetic-local-media-credential-for-tests"


def wav_bytes() -> bytes:
    data = io.BytesIO()
    with wave.open(data, "wb") as audio:
        audio.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
        audio.writeframes(b"\x00\x00" * 4800)
    return data.getvalue()


class MediaStub(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def answer(self, kind, body):
        if self.headers.get("Authorization") != "Bearer " + TOKEN or self.headers.get("Origin"):
            self.send_error(403)
            return
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != "/health":
            self.send_error(404)
            return
        self.answer("application/json", json.dumps({
            "ok": True,
            "residentAudioSchema": self.server.schema,
            "counts": {"residentAudioHit": 0, "residentAudioStored": self.server.stored},
        }).encode())

    def do_POST(self):
        if self.path != "/v1/tts":
            self.send_error(404)
            return
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(payload)
        if self.server.stores_audio:
            self.server.stored += 1
        self.answer("audio/wav", self.server.audio)


class PrewarmTests(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.roster = Path(temporary) / "roster.json"
        self.token = Path(temporary) / "credential"
        self.token.write_text(TOKEN)
        self.lines = json.loads(LINES.read_bytes())["residents"]
        rows = [{
            "characterId": str(uuid4()), "displayName": key, "personality": "临时测试", "voice": f"fixture-{index}",
            "body": {"kind": "villager", "uuid": str(uuid4()), "residentId": key},
            "driver": "hosted_villager", "capabilities": ["dialogue", "nearby_voice"],
        } for index, key in enumerate(self.lines)]
        self.residents = {row["body"]["residentId"]: row for row in rows}
        self.roster.write_text(json.dumps({"schema": 1, "residents": rows}), encoding="utf-8")
        self.server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), MediaStub))
        self.server.schema = 1
        self.server.requests = []
        self.server.stored = 0
        self.server.stores_audio = True
        self.server.audio = wav_bytes()
        worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def test_selected_lines_use_exact_resident_voice_and_public_cache(self):
        resident_id = list(self.residents)[2]
        summary = prewarm(self.roster, self.token, self.url, resident_id, 2, 0)
        self.assertEqual(summary, {"lines": 2, "residents": 1, "workerCounterDelta": {
            "residentAudioHit": 0, "residentAudioStored": 2,
        }})
        expected = self.residents[resident_id]
        ids = set()
        for sent, line in zip(self.server.requests, self.lines[resident_id][:2], strict=True):
            ids.add(UUID(sent.pop("requestId")))
            self.assertEqual(sent, {"actor": expected["body"]["uuid"], "voice": expected["voice"],
                                    "text": line["text"], "reuseResidentAudio": True})
        self.assertEqual(len(ids), 2)

    def test_schema_gate_prevents_synthesis(self):
        self.server.schema = 2
        with self.assertRaisesRegex(ValueError, "schema 1"):
            prewarm(self.roster, self.token, self.url, None, 5, 0)
        self.assertEqual(self.server.requests, [])

    def test_invalid_first_wav_aborts_before_bulk(self):
        self.server.audio = b"invalid audio"
        with self.assertRaisesRegex(ValueError, "invalid WAV"):
            prewarm(self.roster, self.token, self.url, None, 5, 0)
        self.assertEqual(len(self.server.requests), 1)

    def test_no_cache_hit_or_storage_aborts_before_bulk(self):
        self.server.stores_audio = False
        with self.assertRaisesRegex(ValueError, "first WAV did not register"):
            prewarm(self.roster, self.token, self.url, None, 5, 0)
        self.assertEqual(len(self.server.requests), 1)

    def test_rejects_non_loopback_and_credential_urls(self):
        for url in ("http://example.test:8857", "http://user@127.0.0.1:8857", "https://127.0.0.1:8857"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                loopback_origin(url)


if __name__ == "__main__":
    unittest.main()
