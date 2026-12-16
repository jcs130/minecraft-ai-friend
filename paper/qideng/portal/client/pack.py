"""Build the client-only, checksum-pinned, launcher-importable archive offline."""
from hashlib import sha256
import io
import json
from pathlib import Path
import struct
import sys
import zipfile

HERE = Path(__file__).resolve().parent
PUBLIC = HERE.parent / "public" / "qideng-26.3-1.0.0.mrpack"
HOST = "micro.kangqiang.site:25633"


def servers():
    # An uncompressed NBT root with a single visible entry. Leave resource pack consent unset.
    def utf(text):
        data = text.encode("utf8")
        return struct.pack(">H", len(data)) + data

    def string(key, value):
        return b"\x08" + utf(key) + utf(value)

    return (b"\x0a\0\0\x09" + utf("servers") + b"\x0a\0\0\0\x01"
            + string("name", "千灯纪 · 栖灯云城") + string("ip", HOST) + b"\0\0")


def build():
    index = json.loads((HERE / "modrinth.index.json").read_text("utf8"))
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_STORED) as z:
        for name, data in (
            ("modrinth.index.json", json.dumps(index, ensure_ascii=False, separators=(",", ":")).encode()),
            ("overrides/servers.dat", servers()),
        ):
            entry = zipfile.ZipInfo(name)
            entry.create_system = 0
            entry.external_attr = 0o644 << 16
            z.writestr(entry, data)
    return archive.getvalue()


if __name__ == "__main__":
    payload = build()
    if sys.argv[1:] == ["--check"]:
        if payload != PUBLIC.read_bytes():
            raise SystemExit("Rebuild the public archive from its pinned index.")
    elif not sys.argv[1:]:
        PUBLIC.write_bytes(payload)
    else:
        raise SystemExit("Usage: pack.py [--check]")
    print(sha256(payload).hexdigest(), PUBLIC.name, len(payload))
