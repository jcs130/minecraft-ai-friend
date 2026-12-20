"""One local CPU worker per mode. Only the two anonymous pipes carry speech."""

import base64
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path
import sys

RATE = 48_000
MAX_SAMPLES = 6 * RATE
RUNTIME_SHA256 = "dcde8c2b35e3cc84de285a57b29927f663eaaaa33b1563d1eaae08e4225be79c"

# Standalone installations without a private cast retain the public presets.
CAST = {
    "linxi": ("Xiaoyu", 1.00),
    "suli": ("Lingyu", 1.05),
    "vera": ("Lingyu", 0.94),
    "mia": ("Yuewen", 1.02),
    "barton": ("Weiguo", 0.97),
    "allen": ("Junhao", 1.06),
}

# Legacy island assignments. The extended cast uses the same six island voices.
QIANDENG = {
    "linxi": "qdj-public-glass-bead-seller",
    "suli": "qdj-public-pear-basket-sorter",
    "vera": "qdj-public-book-indexer",
    "mia": "qdj-public-grain-sieve-maker",
    "barton": "qdj-public-gate-cobbler",
    "allen": "qdj-public-mountain-hunter",
}


def unique_keys(pairs):
    values = dict(pairs)
    if len(values) != len(pairs):
        raise ValueError("duplicate cast entry")
    return values


MEN = frozenset("r02 r05 r08 r09 r12 s00 s01 s02 s03 s11 s14 s21 s23 smith fletch barton allen".split())
SHOPS = frozenset(f"s{i}{j}" for i in range(3) for j in range(5))
ROLES = frozenset(QIANDENG) | SHOPS | {f"r{i:02}" for i in range(1, 13)} | {
    "smith", "armor", "cleric", "fletch", "ward", "flag", "sheep"}


def catalog(path=None):
    path = path or Path(__file__).with_name("cast.tsv")
    if path.is_symlink() or path.stat().st_size > 65536:
        raise ValueError("invalid catalog")
    rows = path.read_text("utf8").splitlines()
    if rows[0] != "speaker\tgender\tage\tvoice\torigin_job\tbranch_of\tcodes_sha256":
        raise ValueError("invalid catalog header")
    roles, digests = {}, {}
    branches = {shop: [] for shop in SHOPS}
    for line in rows[1:]:
        role, gender, age, alias, job, shop, digest = line.split("\t")
        owner = shop if role == "-" else role
        if (owner not in ROLES or gender != ("男" if owner in MEN else "女")
                or age not in {"年长", "中年", "成年", "青年"} or not job
                or not re.fullmatch(r"(?:qdj-public-|deng-)[a-z0-9-]{2,64}", alias)
                or alias in digests or not re.fullmatch("[a-f0-9]{64}", digest)):
            raise ValueError("unverified voice assignment")
        if role == "-" and shop in branches:
            branches[shop].append(alias)
        elif role in ROLES and role not in roles and shop == "-":
            roles[role] = alias
        else:
            raise ValueError("invalid or duplicate speaker")
        digests[alias] = digest
    if (roles.keys() != ROLES or not all(branches.values()) or len(digests) != 111
            or len(set(digests.values())) != len(digests)
            or any(roles[k] != v for k, v in QIANDENG.items())):
        raise ValueError("incomplete cast")
    return roles, branches, digests


def resolve(role, roles, branches):
    if role in roles:
        return roles[role]
    match = re.fullmatch(r"(s[0-2][0-4])_([a-f0-9]{1,8})", role)
    if not match:
        raise ValueError("unknown voice")
    group = branches[match[1]]
    return group[int(match[2], 16) % len(group)]


def load_cast(folder, extended=None):
    path = folder / "qiandeng.local.json"
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError("invalid cast location")
    with path.open("rb") as stream:
        data = stream.read(2_097_153)
    if len(data) > 2_097_152:
        raise ValueError("oversized cast")
    bank = json.loads(data.decode("utf-8"), object_pairs_hook=unique_keys)
    if not isinstance(bank, dict):
        raise ValueError("expected a cast")
    legacy = bank.keys() == set(QIANDENG.values())
    if legacy and len(data) > 131072:
        raise ValueError("oversized legacy cast")
    if not legacy:
        _, _, digests = extended or catalog()
        if bank.keys() != digests.keys():
            raise ValueError("incomplete voice bank")
    seen = set()
    for alias, codes in bank.items():
        if not isinstance(codes, list) or not 8 <= len(codes) <= 128 or not all(
                isinstance(row, list) and len(row) == 16 and
                all(type(n) is int and 0 <= n < 1024 for n in row) for row in codes):
            raise ValueError("invalid MOSS audio codes")
        if not legacy and hashlib.sha256(json.dumps(codes, separators=(",", ":")).encode()).hexdigest() != digests[alias]:
            raise ValueError("wrong reference for alias")
        seen.add(tuple(map(tuple, codes)))
    if len(seen) != len(bank):
        raise ValueError("duplicate voice")
    return bank


def recognizer(folder):
    import numpy as np
    import sherpa_onnx

    model = sherpa_onnx.OfflineRecognizer.from_paraformer(
        paraformer=str(folder / "model.int8.onnx"), tokens=str(folder / "tokens.txt"),
        provider="cpu", num_threads=2, debug=False)

    def recognize(line):
        pcm = base64.b64decode(line, validate=True)
        if not RATE // 5 <= len(pcm) // 2 <= MAX_SAMPLES or len(pcm) % 2:
            raise ValueError
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        if np.mean(samples * samples) < 0.003 ** 2:
            raise ValueError
        stream = model.create_stream()
        # Sherpa resamples the original 48 kHz SVC waveform to the ASR feature rate.
        stream.accept_waveform(RATE, samples)
        model.decode_stream(stream)
        return " ".join(stream.result.text.split()).encode("utf-8")

    return recognize


def synthesizer(folder, *, custom=False):
    extended = catalog() if custom and Path(__file__).with_name("cast.tsv").exists() else None
    bank = load_cast(folder, extended) if custom else None
    import numpy as np
    import onnxruntime as ort
    import sentencepiece as sp

    # Load only this checked public CPU runtime. No other service is needed.
    path = folder / "ort_cpu_runtime.py"
    source = path.read_bytes()
    if hashlib.sha256(source).hexdigest() != RUNTIME_SHA256:
        raise ValueError("unexpected MOSS runtime")
    spec = importlib.util.spec_from_file_location("qideng_moss_cpu", path)
    moss = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = moss
    exec(compile(source, str(path), "exec"), moss.__dict__)

    class VoiceEngine(moss.OrtCpuRuntime):
        def _create_sessions(self):
            # Only the fixed sampling graphs and streaming decoder are needed.
            tts = self.tts_meta["files"]
            folded = folder / "speed-v1" / "fold"
            codec = self.codec_meta_path.parent / self.codec_meta["files"]["decode_step"]
            return {
                "prefill": self.graph(folded / tts["prefill"], 3),
                "decode": self.graph(folded / tts["decode_step"], 3),
                "local_fixed_sampled_frame": self.graph(folded / tts["local_fixed_sampled_frame"], 2),
                "codec_decode_step": self.graph(codec, 2),
            }

        def graph(self, path, threads):
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = threads
            opts.inter_op_num_threads = 1
            opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
            opts.add_session_config_entry("session.inter_op.allow_spinning", "0")
            session = ort.InferenceSession(str(path), sess_options=opts, providers=["CPUExecutionProvider"])
            if session.get_providers() != ["CPUExecutionProvider"]:
                raise RuntimeError("CPU required")
            return session

    engine = VoiceEngine(folder / "models", sample_mode="fixed", max_new_frames=80)
    config = engine.codec_meta["codec_config"]
    if config["sample_rate"] != RATE or config["downsample_rate"] != 3840:
        raise ValueError("unexpected audio format")
    tokenizer = sp.SentencePieceProcessor(model_file=str(engine.manifest_dir / "tokenizer.model"))
    if custom:
        roles, branches = extended[:2] if len(bank) > 6 else (QIANDENG, {})
        voices = bank
    else:
        cast = CAST
        voices = {v["voice"]: v["prompt_audio_codes"] for v in engine.list_builtin_voices()
                  if v["group"].startswith("Chinese ")}

    def speak(line):
        role, encoded = line.split(b" ", 1)
        key = role.decode("ascii")
        voice, speed = (resolve(key, roles, branches), 1.0) if custom else cast[key]
        text = " ".join(base64.b64decode(encoded, validate=True).decode("utf-8").split())
        if not text or "\x00" in text or len(text) > 512:
            raise ValueError
        # One utterance per turn. Limit the model context as well as the output.
        text = text[:48]
        seed = hashlib.sha256((voice + "\0" + text).encode()).digest()[:8]
        engine.rng = np.random.default_rng(int.from_bytes(seed, "little"))
        rows = engine.build_voice_clone_request_rows(voices[voice], tokenizer.encode(text, out_type=int))
        frames = engine.generate_audio_frames(rows)
        decoder = engine.codec_streaming_session
        decoder.reset()
        chunks = []
        try:
            for i in range(0, len(frames), 8):
                chunk, count = decoder.run_frames(frames[i:i + 8])
                chunks.append(chunk[0, :, :count].mean(axis=0))
        finally:
            decoder.reset()
        raw = np.concatenate(chunks)
        if custom:
            # Preserve the original pitch and the soft limiter of the NPC service.
            pcm = raw[:MAX_SAMPLES]
            hot = np.abs(pcm) > 0.84
            pcm[hot] = np.sign(pcm[hot]) * (0.84 + 0.14 * np.tanh((np.abs(pcm[hot]) - 0.84) / 0.14))
        else:
            positions = np.arange(0, len(raw), speed)[:MAX_SAMPLES]
            pcm = np.interp(positions, np.arange(len(raw)), raw)
        if len(pcm) < RATE // 5 or not np.isfinite(pcm).all() or np.max(np.abs(pcm)) < 0.01:
            raise ValueError
        pcm[-960:] *= np.linspace(1, 0, 960)
        return np.rint(np.clip(pcm, -0.98, 0.98) * 32768).astype("<i2").tobytes()

    return speak


def main():
    # Reserve the original stdout exclusively for framed replies, including when
    # native inference libraries print startup diagnostics to file descriptor 1.
    reply = os.fdopen(os.dup(1), "wb")
    with open(os.devnull, "wb") as sink:
        os.dup2(sink.fileno(), 1)
        # Sherpa logs a native resampling diagnostic for every 48 kHz utterance.
        # A long-lived worker must not stall on an unread stderr pipe.
        os.dup2(sink.fileno(), 2)
    os.environ.update(CUDA_VISIBLE_DEVICES="-1", OMP_NUM_THREADS="1",
                      OPENBLAS_NUM_THREADS="1", HF_HUB_OFFLINE="1")
    try:
        mode, directory = sys.argv[1:]
        folder = Path(directory).resolve(strict=True)
        if mode == "tts-qiandeng":
            process = synthesizer(folder, custom=True)
        else:
            process = {"asr": recognizer, "tts": synthesizer}[mode](folder)
    except Exception:
        reply.write(b"-\n")
        reply.flush()
        return 1
    # Include room for CRLF. Drain an oversized line as exactly one failed request.
    cap = (MAX_SAMPLES * 2 // 3 * 4 if mode == "asr" else 4096) + 2
    stream = sys.stdin.buffer
    while line := stream.readline(cap):
        result = b"-"
        if not line.endswith(b"\n"):
            while line and not line.endswith(b"\n"):
                line = stream.readline(cap)
        else:
            try:
                output = process(line.removesuffix(b"\n").removesuffix(b"\r"))
                if output:
                    result = base64.b64encode(output)
                del output
            except Exception:
                pass  # No exception or temporary file may expose a phrase or waveform.
        reply.write(result + b"\n")
        reply.flush()
        del line, result
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
