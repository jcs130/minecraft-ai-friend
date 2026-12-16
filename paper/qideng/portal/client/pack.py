"""Build the client-only, checksum-pinned, launcher-importable archive offline."""
from hashlib import sha256
import io
import json
from pathlib import Path
import struct
import sys
import zipfile

HERE = Path(__file__).resolve().parent
PUBLIC = HERE.parent / "public" / "qideng-26.3-1.1.0.mrpack"
HELPER = PUBLIC.with_name("qideng-closet-1.1.0.jar")
MODEL_HASH = "831102311a4d476d89da6f55bcc3299e646ca999c3e54723cc30560084108641"
MODEL_PATH = "overrides/config/qideng-closet/" + MODEL_HASH + ".ysm"
HELPER_PATH = "overrides/mods/" + HELPER.name
CREDIT_PATH = "overrides/config/qideng-closet/CREDITS.txt"
CREDIT = ("雪鸢 1.0.2 · 苏溟 · CC0\nhttps://ysmhub.top/models/import-831102311a4d-2e27044e\n"
          "保留作者原始 .ysm 文件，未改动模型。\n"
          "ModernYSM 内置资源由本机模组提供，署名与许可见模组模型详情。\n").encode()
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


def build(source=None):
    # Offline rebuilds can reuse the exact unmodified, checksum-pinned CC0 asset in the release.
    # For a fresh build specify --original with the author's original archive.
    if source:
        model = source.read_bytes()
    else:
        with zipfile.ZipFile(PUBLIC) as z:
            if z.getinfo(MODEL_PATH).file_size != 8255771:
                raise ValueError("unexpected original model")
            model = z.read(MODEL_PATH)
    if sha256(model).hexdigest() != MODEL_HASH:
        raise ValueError("wrong original model")
    with zipfile.ZipFile(HELPER) as h:
        allowed={"fabric.mod.json","qideng-client.tsv","qideng-closet.mixins.json",
                 "city/qideng/client/mixin/PreviewGuard.class"} | {
            "city/qideng/client/Closet"+t+".class" for t in ("","$Request","$Reply","$Entry")}
        if set(h.namelist())!=allowed or len(h.namelist())!=len(allowed) or h.testzip():
            raise ValueError("unexpected client code")
    index = json.loads((HERE / "modrinth.index.json").read_text("utf8"))
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_STORED) as z:
        for name, data in (
            ("modrinth.index.json", json.dumps(index, ensure_ascii=False, separators=(",", ":")).encode()),
            ("overrides/servers.dat", servers()),
            (HELPER_PATH, HELPER.read_bytes()),
            (MODEL_PATH, model),
            (CREDIT_PATH, CREDIT),
        ):
            entry = zipfile.ZipInfo(name)
            entry.create_system = 0
            entry.external_attr = 0o644 << 16
            z.writestr(entry, data)
    return archive.getvalue()


if __name__ == "__main__":
    original = len(sys.argv)==3 and sys.argv[1]=="--original"
    payload = build(Path(sys.argv[2]) if original else None)
    if sys.argv[1:] == ["--check"]:
        if payload != PUBLIC.read_bytes():
            raise SystemExit("Rebuild the public archive from its pinned index.")
    elif not sys.argv[1:] or original:
        PUBLIC.write_bytes(payload)
    else:
        raise SystemExit("Usage: pack.py [--check]")
    print(sha256(payload).hexdigest(), PUBLIC.name, len(payload))
