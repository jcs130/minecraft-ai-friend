from __future__ import annotations

import argparse
from contextlib import ExitStack
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

PACK_FILE = "qiandengji-cosmetics.json"
VOICE_FILE = "maid-java-voice.zip"
SOUND_FILE = "assets/qiandengji/sounds.json"
PACK_ID = re.compile(r"[a-z0-9_.-]{1,64}")
NATIVE_META = re.compile(r"assets/([a-z0-9_.-]{1,64})/maid_sound\.json")
SAFE_RELATION = re.compile(r"[a-z0-9_/.-]+")
IDLE = "touhou_little_maid:maid.mode.idle"


def json_bytes(data):
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def zip_write(archive, name, data):
    entry = ZipInfo(name, date_time=(2026, 12, 4, 0, 0, 0))
    entry.compress_type = ZIP_DEFLATED
    archive.writestr(entry, data)


def rel_paths(archive, prefix):
    return [name for name in archive.namelist() if name.startswith(prefix) and not name.endswith("/")]


def display_name(archive, voice_id, raw):
    tag = raw.removeprefix("{").removesuffix("}")
    if tag == raw:
        return raw
    # Some packs keep their translations in the default namespace.
    for language in ("zh_cn", "en_us", "ja_jp"):
        for namespace in (voice_id, "touhou_little_maid"):
            lang_path = f"assets/{namespace}/lang/{language}.json"
            if lang_path not in archive.namelist():
                continue
            value = json.loads(archive.read(lang_path).decode("utf-8-sig")).get(tag)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return voice_id.replace("_", " ")


def collect_packs(source_dir, exit_stack):
    packs = {}
    for path in sorted(source_dir.glob("*.zip")):
        archive = exit_stack.enter_context(ZipFile(path))
        for name in archive.namelist():
            match = NATIVE_META.fullmatch(name)
            if not match:
                continue
            voice_id = match.group(1)
            if not PACK_ID.fullmatch(voice_id) or voice_id in packs:
                raise ValueError(f"Invalid or duplicate native voice ID {voice_id} in {path.name}")
            metadata = json.loads(archive.read(name).decode("utf-8-sig"))
            packs[voice_id] = (archive, path.name, metadata)
    return packs


def copy_zip(source, target, replacements):
    with ZipFile(source) as old, ZipFile(target, "w") as new:
        for row in old.infolist():
            if row.filename in replacements:
                zip_write(new, row.filename, replacements.pop(row.filename))
            else:
                # Preserve bytes and metadata of implementation, dependencies and unrelated assets.
                with old.open(row) as before, new.open(row, "w") as after:
                    shutil.copyfileobj(before, after)
        if replacements:
            raise ValueError(f"Candidate archive entries missing: {list(replacements)}")


def build(platform, bridge, source_dir, output):
    output.mkdir(parents=True, exist_ok=False)
    with ZipFile(platform) as base:
        catalogue = json.loads(base.read(PACK_FILE))
    with ZipFile(bridge) as base:
        old_resource = base.read(VOICE_FILE)
    old_voices = {row["id"]: row for row in catalogue["voices"]}
    known_events = [event["id"] for event in next(iter(old_voices.values()))["events"]]
    route_map = {
        event: re.compile(re.escape(event.split(":", 1)[1].replace(".", "/")) + r"[0-9]*\.ogg")
        for event in known_events
    }

    vanilla_path = output / "qiandengji-maid-voice-java-20261207-r1.zip"
    native_path = output / "Qiandengji-Maid-Voices-TLM-20261207-r1.zip"
    sources = {}
    with ExitStack() as stack:
        packs = collect_packs(source_dir, stack)
        old_pack = stack.enter_context(ZipFile(io.BytesIO(old_resource)))
        vanilla_zip = stack.enter_context(ZipFile(vanilla_path, "w"))
        native_zip = stack.enter_context(ZipFile(native_path, "w"))
        sounds = json.loads(old_pack.read(SOUND_FILE))
        vanilla_meta = json.loads(old_pack.read("pack.mcmeta"))
        vanilla_meta["pack"]["description"] = "千灯纪原生女仆音色 20261207"
        zip_write(vanilla_zip, "pack.mcmeta", json_bytes(vanilla_meta))
        zip_write(native_zip, "pack.mcmeta", json_bytes(vanilla_meta))
        for name in old_pack.namelist():
            if name not in (SOUND_FILE, "CREDITS-VOICE.txt", "pack.mcmeta"):
                zip_write(vanilla_zip, name, old_pack.read(name))
        credits = [old_pack.read("CREDITS-VOICE.txt").decode("utf-8-sig").strip()]
        for voice_id, (archive, source, metadata) in sorted(packs.items()):
            if voice_id in old_voices:
                # Keep the previously shipped builtin voices and their assets byte-identical.
                continue
            prefix = f"assets/{voice_id}/"
            name = display_name(archive, voice_id, metadata.get("pack_name", voice_id))
            authors = metadata.get("author", [])
            if isinstance(authors, str):
                authors = [authors]
            events = []
            sounds_prefix = prefix + "sounds/"
            available = {}
            for filepath in sorted(rel_paths(archive, sounds_prefix)):
                relpath = filepath.removeprefix(sounds_prefix)
                if not SAFE_RELATION.fullmatch(relpath) or ".." in relpath.split("/"):
                    raise ValueError(f"Unsafe voice path {filepath}")
                match = next((event for event, matcher in route_map.items() if matcher.fullmatch(relpath)), None)
                if match is None:
                    continue
                content = archive.read(filepath)
                if not content.startswith(b"OggS") or b"\x01vorbis" not in content[:256]:
                    raise ValueError(f"Not Vorbis OGG: {source}/{filepath}")
                resource = f"voices/{voice_id}/{relpath}"
                zip_write(vanilla_zip, "assets/qiandengji/sounds/" + resource, content)
                available.setdefault(match, []).append({
                    "source": f"{source}!/{filepath}",
                    "path": resource,
                    "sha256": hashlib.sha256(content).hexdigest(),
                    "bytes": len(content),
                })
            if not available:
                continue
            for filepath in sorted(rel_paths(archive, prefix)):
                if not filepath.endswith((".json", ".png", ".ogg")):
                    continue
                rest = filepath.removeprefix(prefix)
                if not SAFE_RELATION.fullmatch(rest) or ".." in rest.split("/"):
                    raise ValueError(f"Unsafe native asset path {filepath}")
                zip_write(native_zip, filepath, archive.read(filepath))
            for event in known_events:
                files = available.get(event)
                if not files:
                    continue
                route = f"voice.{voice_id}.{event.split(':', 1)[1]}"
                sounds[route] = {"sounds": ["qiandengji:" + row["path"].removesuffix(".ogg") for row in files]}
                events.append({"id": event, "transport": "qiandengji:" + route, "files": files})
            preferred = (IDLE, "touhou_little_maid:maid.environment.morning",
                         "touhou_little_maid:maid.ai.tamed", "touhou_little_maid:maid.ai.item_get")
            first = next((event for event in preferred if event in available), next(iter(available)))
            old_voices[voice_id] = {
                "id": voice_id, "name": name, "authors": authors, "url": metadata.get("url", ""),
                "events": events, "preferredPreviewEvent": first,
            }
            sources[voice_id] = {
                "archive": source, "events": len(events), "clips": sum(len(row["files"]) for row in events),
                "previewEvent": first,
            }
            credits.append(f"{name} ({voice_id}): {', '.join(authors)} {metadata.get('url', '')} [{source}]")
        zip_write(vanilla_zip, SOUND_FILE, json_bytes(sounds))
        zip_write(vanilla_zip, "CREDITS-VOICE.txt", ("\n".join(credits) + "\n").encode("utf-8"))
        zip_write(native_zip, "CREDITS-VOICE.txt", ("\n".join(credits) + "\n").encode("utf-8"))

    catalogue["voices"] = list(old_voices.values())
    (output / PACK_FILE).write_bytes(json_bytes(catalogue))
    copy_zip(platform, output / platform.name, {PACK_FILE: json_bytes(catalogue)})
    (output / "source-voices.json").write_bytes(json_bytes(sources))
    return catalogue, vanilla_path, native_path


def verify(catalogue, vanilla_path, native_path):
    assert len(catalogue["voices"]) >= 100, "Original sample voices missing"
    sounds = {}
    sample_files = 0
    with ZipFile(vanilla_path) as resource, ZipFile(native_path) as native:
        assert len(resource.namelist()) == len(set(resource.namelist()))
        assert len(native.namelist()) == len(set(native.namelist()))
        sounds = json.loads(resource.read(SOUND_FILE))
        for voice in catalogue["voices"]:
            clips = {event["id"]: event for event in voice["events"] if event["files"]}
            assert clips, voice["id"]
            assert voice.get("preferredPreviewEvent", IDLE) in clips, voice["id"]
            for event in clips.values():
                refs = sounds[event["transport"].split(":", 1)[1]]["sounds"]
                assert len(refs) == len(event["files"])
                for clip, ref in zip(event["files"], refs):
                    data = resource.read("assets/qiandengji/sounds/" + ref.split(":", 1)[1] + ".ogg")
                    assert clip["sha256"] == hashlib.sha256(data).hexdigest()
                    assert clip["bytes"] == len(data)
                    sample_files += 1
            if voice.get("preferredPreviewEvent"):
                assert "assets/" + voice["id"] + "/maid_sound.json" in native.namelist()
    return {
        "voicePacks": len(catalogue["voices"]), "registeredSounds": len(sounds),
        "sampleFilesReadBack": sample_files,
        "vanillaBytes": vanilla_path.stat().st_size,
        "vanillaSha1": hashlib.sha1(vanilla_path.read_bytes()).hexdigest(),
        "vanillaSha256": hashlib.sha256(vanilla_path.read_bytes()).hexdigest(),
        "nativeBytes": native_path.stat().st_size,
        "nativeSha256": hashlib.sha256(native_path.read_bytes()).hexdigest(),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build paired Java/Touhou Little Maid voice catalogues from installed server assets.")
    parser.add_argument("platform", type=Path)
    parser.add_argument("bridge", type=Path)
    parser.add_argument("native_sources", type=Path)
    parser.add_argument("output", type=Path)
    options = parser.parse_args()
    data, vanilla, native = build(options.platform, options.bridge, options.native_sources, options.output)
    report = verify(data, vanilla, native)
    (options.output / "readback.json").write_bytes(json_bytes(report))
    print(json.dumps(report))
