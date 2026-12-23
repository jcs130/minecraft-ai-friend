import io
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.server import BaseHTTPRequestHandler
import json
import os
import time
from pathlib import Path
import tempfile
import threading
import unittest
from urllib import error, request
import uuid
import wave

import numpy as np
import voice_service
from voice_service import Handler, MediaError, ReceiptStore, ThreadingHTTPServer, VoiceService, normalized_wav, read_wav


def wav(rate=24000, seconds=0.5, channels=1, silent=False):
    samples = np.zeros(round(rate * seconds)) if silent else np.sin(np.arange(round(rate * seconds)) * 2 * np.pi * 440 / rate) * 0.2
    if channels == 2:
        samples = np.stack((samples, samples), axis=1)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(channels)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes((samples * 32767).astype("<i2").tobytes())
    return buffer.getvalue()


class FakeRecognizer:
    calls = 0
    def create_stream(self):
        class Stream:
            def accept_waveform(self, rate, samples):
                assert rate == 24000 and len(samples) == 12000
            class result:
                text = "去公会拿装备"
        return Stream()
    def decode_stream(self, _stream):
        self.calls += 1


class ResidentRenderer:
    def __init__(self):
        self.audio = wav(rate=48000)
        self.reference = "1" * 64
        self.transcript = "原始参考声音。"
        self.version = "candidate-a"
        self.last = None
        self.calls = []
        self.unavailable = False
        self.wrong_trace = False
        self.delay = 0

    def __call__(self, packet, timeout):
        if self.unavailable and packet.get_method() == "GET":
            raise OSError("catalogue not ready")
        if packet.full_url.endswith("/health"):
            health = {"status": "ok", "backend": "nvvspeech-voxcpm2", "model_revision": self.version,
                      "pronunciation": {"policy": "deterministic", "last_ms": len(self.calls)}, "last_request": self.last}
            return io.BytesIO(json.dumps(health).encode())
        if "/v1/audio/voices/" in packet.full_url:
            identity = {"id": packet.full_url.rsplit("/", 1)[1], "reference_sha256": self.reference, "reference_text": self.transcript}
            return io.BytesIO(json.dumps(identity).encode())
        content = json.loads(packet.data)
        self.calls.append(content)
        time.sleep(self.delay)
        with wave.open(io.BytesIO(self.audio), "rb") as samples:
            digest = sha256(samples.readframes(samples.getnframes())).hexdigest()
        self.last = {"outcome": "completed", "voice": content["voice"], "reference_sha256": self.reference,
                     "input_sha256": sha256(content["input"].encode()).hexdigest(),
                     "pcm_sha256": "2" * 64 if self.wrong_trace else digest}
        return io.BytesIO(self.audio)


class VoiceServiceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.config = {"state_directory": self.directory.name, "tts_endpoint": "http://127.0.0.1:8017/v1/audio/speech"}
        self.actor, self.request = str(uuid.uuid4()), str(uuid.uuid4())
    def tearDown(self):
        self.directory.cleanup()
    def test_wav_stereo_and_resample_preserve_duration_and_signal(self):
        output = normalized_wav(wav(channels=2))
        rate, samples = read_wav(output)
        self.assertEqual(rate, 48000)
        self.assertEqual(len(samples), 24000)
        self.assertGreater(float(np.sqrt(np.mean(samples ** 2))), 0.1)
    def test_invalid_wav_and_truncation_are_rejected(self):
        for value in (b"mp3-content", wav()[:-4]):
            with self.assertRaises(MediaError):
                read_wav(value)
    def test_duration_limit_is_not_silent_truncation(self):
        with self.assertRaisesRegex(MediaError, "DURATION"):
            read_wav(wav(seconds=30.1))
    def test_reused_request_with_changed_content_is_rejected(self):
        store = ReceiptStore(self.directory.name)
        self.assertEqual(store.begin("same", "a")[0], "new")
        with self.assertRaisesRegex(MediaError, "REQUEST_ID_REUSED"):
            store.begin("same", "b")
        store.close()
    def test_interrupted_request_remains_unknown_after_restart(self):
        store = ReceiptStore(self.directory.name)
        store.begin("request", "fingerprint")
        store.close()
        store = ReceiptStore(self.directory.name)
        self.assertEqual(store.begin("request", "fingerprint")[0], "unknown")
        store.close()
    def test_asr_once_and_no_audio_persisted(self):
        recognizer = FakeRecognizer()
        service = VoiceService(self.config, recognizer=recognizer)
        try:
            first = service.transcribe(self.actor, self.request, wav())
            self.assertEqual(first["text"], "去公会拿装备")
            self.assertEqual(first, service.transcribe(self.actor, self.request, wav()))
            self.assertEqual(recognizer.calls, 1)
            self.assertEqual(list(Path(self.directory.name).glob("*.wav")), [])
        finally:
            service.store.close()
    def test_silence_does_not_call_asr(self):
        recognizer = FakeRecognizer()
        service = VoiceService(self.config, recognizer=recognizer)
        try:
            self.assertEqual(service.transcribe(self.actor, self.request, wav(silent=True))["state"], "silence")
            self.assertEqual(recognizer.calls, 0)
        finally:
            service.store.close()
    def test_tts_uses_original_backend_once_and_replays_cached_audio_only(self):
        calls = []
        def opener(request, timeout):
            calls.append(json.loads(request.data))
            self.assertEqual(timeout, 30)
            return io.BytesIO(wav())
        service = VoiceService(self.config, opener=opener)
        request = {"actor": self.actor, "requestId": self.request, "voice": "existing-voice", "text": "去公会拿装备"}
        try:
            first = service.tts(request)
            self.assertEqual(first, service.tts(request))
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0]["voice"], "existing-voice")
            self.assertEqual(read_wav(first)[0], 48000)
        finally:
            service.store.close()
    def test_non_private_backend_is_not_accepted(self):
        with self.assertRaises(MediaError):
            VoiceService({**self.config, "tts_endpoint": "https://example.com/tts"})

    def test_string_voice_catalog_from_actual_tts_schema(self):
        service = VoiceService(self.config, opener=lambda *_a, **_kw: io.BytesIO(b'{"voices":["cormi-F6","bad id"]}'))
        try:
            self.assertEqual(service.voices(), {"voices": [{"id": "cormi-F6", "label": "cormi-F6"}]})
        finally:
            service.store.close()

    def test_evicted_audio_keeps_receipt_and_never_resynthesizes(self):
        calls = []
        def opener(*_a, **_kw):
            calls.append(1)
            return io.BytesIO(wav())
        service = VoiceService(self.config, opener=opener)
        request = {"actor": self.actor, "requestId": self.request, "voice": "existing", "text": "去冒险"}
        try:
            service.tts(request)
            file = next(Path(self.directory.name).glob("*.wav"))
            os.utime(file, (time.time() - 7200, time.time() - 7200))
            service.prune_audio()
            with self.assertRaisesRegex(MediaError, "EXPIRED_DO_NOT_REPLAY"):
                service.tts(request)
            self.assertEqual(calls, [1])
        finally:
            service.store.close()


class ResidentAudioTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.config = {"state_directory": folder.name, "tts_endpoint": "http://127.0.0.1:8017/v1/audio/speech"}
        self.renderer = ResidentRenderer()
        self.actor = str(uuid.uuid4())

    def service(self):
        service = VoiceService(self.config, opener=self.renderer)
        self.addCleanup(service.store.close)
        return service

    def delivery(self, **changes):
        return {"actor": self.actor, "requestId": str(uuid.uuid4()), "voice": "resident-test",
                "text": "沿石板路到公会。", "reuseResidentAudio": True} | changes

    def test_durable_content_has_fresh_delivery_receipts(self):
        one = self.service()
        original = self.delivery()
        raw = one.tts(original)
        original_copy = one.tts(original)
        self.assertEqual(raw, original_copy)
        self.assertEqual(one.counts["tts"], 1)
        with self.assertRaisesRegex(MediaError, "REQUEST_ID_REUSED"):
            one.tts(original | {"reuseResidentAudio": False})
        another = self.delivery(actor=str(uuid.uuid4()))
        two = self.service()  # A new instance with a fresh process-local cache view.
        self.assertEqual(two.tts(another), raw)
        self.assertEqual(len(self.renderer.calls), 1)
        self.assertEqual(two.counts["residentAudioHit"], 1)
        for row in (original, another):
            key = f"tts:{row['actor']}:{row['requestId']}"
            receipt = two.store.db.execute("SELECT state,result FROM jobs WHERE key=?", (key,)).fetchone()
            self.assertEqual(receipt[0], "done")
            self.assertEqual(json.loads(receipt[1])["sha256"], sha256(raw).hexdigest())
        self.assertEqual(len(list(two.store.root.glob("*.wav"))), 2)

    def test_private_reuse_is_scoped_to_resident_and_original_listener(self):
        service = self.service()
        listener = str(uuid.uuid4())
        service.tts(self.delivery(residentAudioAudience=listener))
        service.tts(self.delivery(residentAudioAudience=listener))
        self.assertEqual(len(self.renderer.calls), 1)
        service.tts(self.delivery(residentAudioAudience=str(uuid.uuid4())))
        service.tts(self.delivery(residentAudioAudience=listener, actor=str(uuid.uuid4())))
        service.tts(self.delivery())
        service.tts(self.delivery(reuseResidentAudio=False))
        self.assertEqual(len(self.renderer.calls), 5)
        self.assertEqual(service.counts["residentAudioHit"], 1)

    def test_reference_transcript_render_update_and_expiry_invalidate(self):
        service = self.service()
        original = self.delivery()
        service.tts(original)
        self.renderer.reference = "3" * 64
        service.tts(self.delivery())
        self.renderer.transcript = "改过参考的文本。"
        service.tts(self.delivery())
        self.renderer.version = "candidate-b"
        service.tts(self.delivery())
        self.assertEqual(len(self.renderer.calls), 4)
        for path in service.resident_audio.root.glob("*.wav-cache"):
            stale = time.time() - service.resident_audio.maximum_age - 2
            os.utime(path, (stale, stale))
        service.tts(self.delivery())
        self.assertEqual(len(self.renderer.calls), 5)
        self.assertEqual(len(list(service.resident_audio.root.glob("*.wav-cache"))), 1)

    def test_unavailable_identity_or_unverified_native_receipt_never_uses_wav_cache(self):
        service = self.service()
        service.tts(self.delivery())
        self.renderer.unavailable = True
        service.tts(self.delivery())
        self.renderer.unavailable = False
        self.renderer.wrong_trace = True
        self.renderer.reference = "4" * 64
        service.tts(self.delivery())
        service.tts(self.delivery())
        self.assertEqual(len(self.renderer.calls), 4)
        self.assertEqual(service.counts["residentAudioHit"], 0)
        self.assertEqual(service.counts["residentAudioStored"], 1)

    def test_concurrent_new_deliveries_synthesize_once(self):
        service = self.service()
        self.renderer.delay = .08
        jobs = [self.delivery(), self.delivery(), self.delivery()]
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(service.tts, jobs))
        self.assertTrue(all(result == results[0] for result in results))
        self.assertEqual(len(self.renderer.calls), 1)
        self.assertEqual(service.counts["residentAudioHit"], 2)
        self.assertEqual(service.counts["tts"], 3)

    def test_cached_wav_still_requires_http_auth_and_no_origin(self):
        service = self.service()
        service.tts(self.delivery())
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            server.token, server.service = "synthetic-test-secret", service
            server.capacity = threading.BoundedSemaphore(8)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                endpoint = f"http://127.0.0.1:{server.server_port}/v1/tts"
                payload = json.dumps(self.delivery()).encode()
                for headers in ({}, {"Authorization": "Bearer synthetic-test-secret", "Origin": "http://127.0.0.1"}):
                    with self.assertRaises(error.HTTPError) as blocked:
                        request.urlopen(request.Request(endpoint, data=payload, headers=headers), timeout=2)
                    self.assertEqual(blocked.exception.code, 403)
                    blocked.exception.close()
                signed = request.Request(endpoint, data=payload, headers={"Authorization": "Bearer synthetic-test-secret"})
                with request.urlopen(signed, timeout=2) as result:
                    self.assertEqual(result.headers.get_content_type(), "audio/wav")
                    self.assertTrue(result.read().startswith(b"RIFF"))
                self.assertEqual(len(self.renderer.calls), 1)
                self.assertEqual(service.counts["tts"], 2)
            finally:
                server.shutdown()
                worker.join()

    def test_gpu_tts_saturation_does_not_block_cpu_asr_and_status_codes_propagate(self):
        release = threading.Event()
        entered = threading.Event()
        mode = {"behavior": "block"}

        def opener(packet, timeout):
            if mode["behavior"] == "block":
                entered.set()
                release.wait(5)
                return io.BytesIO(wav())
            if mode["behavior"] == "503":
                raise error.HTTPError(packet.full_url, 503, "Busy", {}, io.BytesIO(b'{"error":"Speech queue timeout"}'))
            if mode["behavior"] == "timeout":
                raise TimeoutError("upstream timed out")
            return io.BytesIO(wav())

        service = VoiceService(self.config, recognizer=FakeRecognizer(), opener=opener)
        self.addCleanup(service.store.close)
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            server.token, server.service = "synthetic-test-secret", service
            server.capacity = threading.BoundedSemaphore(8)
            server.gpu_tts_capacity = threading.BoundedSemaphore(1)
            server.cpu_asr_capacity = threading.BoundedSemaphore(2)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            auth = {"Authorization": "Bearer synthetic-test-secret"}
            try:
                base = f"http://127.0.0.1:{server.server_port}"
                payload = lambda: json.dumps({
                    "actor": self.actor, "requestId": str(uuid.uuid4()),
                    "voice": "resident-test", "text": "测试池隔离。",
                }).encode()
                t = threading.Thread(target=lambda: request.urlopen(request.Request(base + "/v1/tts", data=payload(), headers=auth), timeout=5).read())
                t.start()
                self.assertTrue(entered.wait(2))
                # Second GPU TTS hits 429 on gpu_tts_capacity(1), while CPU ASR still returns 200.
                with self.assertRaises(error.HTTPError) as busy_tts:
                    request.urlopen(request.Request(base + "/v1/tts", data=payload(), headers=auth), timeout=2)
                self.assertEqual(busy_tts.exception.code, 429)
                busy_tts.exception.close()

                asr_headers = {**auth, "Content-Type": "audio/wav", "X-Actor": self.actor, "X-Request-Id": str(uuid.uuid4())}
                with request.urlopen(request.Request(base + "/v1/asr", data=wav(), headers=asr_headers), timeout=2) as asr_resp:
                    self.assertEqual(asr_resp.status, 200)
                    self.assertEqual(json.loads(asr_resp.read())["text"], "去公会拿装备")

                release.set()
                t.join(3)

                mode["behavior"] = "503"
                with self.assertRaises(error.HTTPError) as upstream_busy:
                    request.urlopen(request.Request(base + "/v1/tts", data=payload(), headers=auth), timeout=2)
                self.assertEqual(upstream_busy.exception.code, 503)
                upstream_busy.exception.close()

                mode["behavior"] = "timeout"
                with self.assertRaises(error.HTTPError) as upstream_to:
                    request.urlopen(request.Request(base + "/v1/tts", data=payload(), headers=auth), timeout=2)
                self.assertEqual(upstream_to.exception.code, 504)
                upstream_to.exception.close()
            finally:
                release.set()
                server.shutdown()
                worker.join()

    def test_tts_lock_timeout_returns_503_without_hanging(self):
        service = self.service()
        old_lock_timeout = voice_service.TTS_LOCK_TIMEOUT
        voice_service.TTS_LOCK_TIMEOUT = 0.05
        self.addCleanup(setattr, voice_service, "TTS_LOCK_TIMEOUT", old_lock_timeout)
        service.tts_lock.acquire()
        self.addCleanup(service.tts_lock.release)
        with self.assertRaises(voice_service.UpstreamBusyError):
            service.synthesize_tts({"input": "你好", "voice": "v"})

    def test_response_close_exception_still_releases_tts_lock(self):
        state = {"fail_close": True}
        sample = wav()

        class FailingCloseResponse:
            def __init__(self, data):
                self._buf = io.BytesIO(data)
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                self.close()
            def read(self, n=-1):
                return self._buf.read(n)
            def close(self):
                if state["fail_close"]:
                    raise OSError("simulated close error")

        service = VoiceService(self.config, opener=lambda *_a, **_kw: FailingCloseResponse(sample))
        self.addCleanup(service.store.close)
        with self.assertRaises(OSError):
            service.synthesize_tts({"input": "你好", "voice": "v"})
        self.assertFalse(service.tts_lock.locked())
        state["fail_close"] = False
        self.assertEqual(service.synthesize_tts({"input": "第二句", "voice": "v"}), sample)

    def test_real_queue_contention_returns_http_503_and_no_pool_leak(self):
        entered = threading.Event()
        release = threading.Event()
        old_lock_timeout = voice_service.TTS_LOCK_TIMEOUT
        voice_service.TTS_LOCK_TIMEOUT = 0.08
        self.addCleanup(setattr, voice_service, "TTS_LOCK_TIMEOUT", old_lock_timeout)

        def slow_opener(_packet, timeout):
            entered.set()
            release.wait(5)
            return io.BytesIO(wav())

        service = VoiceService(self.config, opener=slow_opener)
        self.addCleanup(service.store.close)
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            server.token, server.service = "synthetic-test-secret", service
            server.capacity = threading.BoundedSemaphore(8)
            server.gpu_tts_capacity = threading.BoundedSemaphore(2)
            server.cpu_asr_capacity = threading.BoundedSemaphore(2)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            auth = {"Authorization": "Bearer synthetic-test-secret"}
            base = f"http://127.0.0.1:{server.server_port}"
            payload = lambda: json.dumps({
                "actor": self.actor, "requestId": str(uuid.uuid4()),
                "voice": "resident-test", "text": "真实排队测试。",
            }).encode()
            try:
                t = threading.Thread(target=lambda: request.urlopen(request.Request(base + "/v1/tts", data=payload(), headers=auth), timeout=5).read())
                t.start()
                self.assertTrue(entered.wait(2))
                with self.assertRaises(error.HTTPError) as queued_busy:
                    request.urlopen(request.Request(base + "/v1/tts", data=payload(), headers=auth), timeout=2)
                self.assertEqual(queued_busy.exception.code, 503)
                queued_busy.exception.close()
                release.set()
                t.join(3)
                # Verify zero semaphore leak: both GPU permits can be acquired immediately.
                self.assertTrue(server.gpu_tts_capacity.acquire(blocking=False))
                self.assertTrue(server.gpu_tts_capacity.acquire(blocking=False))
                server.gpu_tts_capacity.release()
                server.gpu_tts_capacity.release()
            finally:
                release.set()
                server.shutdown()
                worker.join()

    def test_total_deadline_returns_http_504_and_releases_all_pools(self):
        old_timeout = voice_service.TTS_TIMEOUT
        voice_service.TTS_TIMEOUT = 0.08
        self.addCleanup(setattr, voice_service, "TTS_TIMEOUT", old_timeout)

        class TrickleResponse:
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                self.close()
            def read(self, _n=-1):
                time.sleep(0.04)
                return b"abcd"
            def close(self):
                pass

        service = VoiceService(self.config, opener=lambda *_a, **_kw: TrickleResponse())
        self.addCleanup(service.store.close)
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            server.token, server.service = "synthetic-test-secret", service
            server.capacity = threading.BoundedSemaphore(8)
            server.gpu_tts_capacity = threading.BoundedSemaphore(2)
            server.cpu_asr_capacity = threading.BoundedSemaphore(2)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            auth = {"Authorization": "Bearer synthetic-test-secret"}
            base = f"http://127.0.0.1:{server.server_port}"
            payload = json.dumps({
                "actor": self.actor, "requestId": str(uuid.uuid4()),
                "voice": "resident-test", "text": "慢滴流超时测试。",
            }).encode()
            try:
                with self.assertRaises(error.HTTPError) as timed_out:
                    request.urlopen(request.Request(base + "/v1/tts", data=payload, headers=auth), timeout=2)
                self.assertEqual(timed_out.exception.code, 504)
                timed_out.exception.close()
                self.assertFalse(service.tts_lock.locked())
                self.assertTrue(server.gpu_tts_capacity.acquire(blocking=False))
                self.assertTrue(server.gpu_tts_capacity.acquire(blocking=False))
                server.gpu_tts_capacity.release()
                server.gpu_tts_capacity.release()
                self.assertTrue(server.cpu_asr_capacity.acquire(blocking=False))
                self.assertTrue(server.cpu_asr_capacity.acquire(blocking=False))
                server.cpu_asr_capacity.release()
                server.cpu_asr_capacity.release()
            finally:
                server.shutdown()
                worker.join()

    def test_real_socket_trickle_response_hits_504_at_deadline_and_releases_locks(self):
        stop_trickle = threading.Event()
        self.addCleanup(stop_trickle.set)

        class TrickleUpstream(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass
            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", "4096")
                self.end_headers()
                try:
                    for _ in range(4096):
                        if stop_trickle.is_set():
                            return
                        self.wfile.write(b"x")
                        self.wfile.flush()
                        stop_trickle.wait(0.025)
                except OSError:
                    pass

        upstream = ThreadingHTTPServer(("127.0.0.1", 0), TrickleUpstream)
        upstream.daemon_threads = True
        upstream_thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        upstream_thread.start()
        self.addCleanup(lambda: (stop_trickle.set(), upstream.shutdown(), upstream.server_close(), upstream_thread.join(2)))

        old_timeout = voice_service.TTS_TIMEOUT
        voice_service.TTS_TIMEOUT = 0.15
        self.addCleanup(setattr, voice_service, "TTS_TIMEOUT", old_timeout)

        cfg = {
            "state_directory": self.config["state_directory"],
            "tts_endpoint": f"http://127.0.0.1:{upstream.server_port}/v1/audio/speech",
        }
        service = VoiceService(cfg)
        self.addCleanup(service.store.close)
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            server.token, server.service = "synthetic-test-secret", service
            server.capacity = threading.BoundedSemaphore(8)
            server.gpu_tts_capacity = threading.BoundedSemaphore(2)
            server.cpu_asr_capacity = threading.BoundedSemaphore(2)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            auth = {"Authorization": "Bearer synthetic-test-secret"}
            payload = json.dumps({
                "actor": self.actor, "requestId": str(uuid.uuid4()),
                "voice": "resident-test", "text": "真实套接字滴流超时测试。",
            }).encode()
            try:
                started = time.monotonic()
                with self.assertRaises(error.HTTPError) as timed_out:
                    request.urlopen(request.Request(f"http://127.0.0.1:{server.server_port}/v1/tts", data=payload, headers=auth), timeout=3)
                elapsed = time.monotonic() - started
                self.assertEqual(timed_out.exception.code, 504)
                timed_out.exception.close()
                self.assertLess(elapsed, 0.35, f"trickle exceeded strict total deadline: {elapsed:.3f}s")
                self.assertFalse(service.tts_lock.locked())
                self.assertTrue(server.gpu_tts_capacity.acquire(blocking=False))
                self.assertTrue(server.gpu_tts_capacity.acquire(blocking=False))
                server.gpu_tts_capacity.release()
                server.gpu_tts_capacity.release()
            finally:
                stop_trickle.set()
                server.shutdown()
                worker.join()


if __name__ == "__main__":
    unittest.main()
