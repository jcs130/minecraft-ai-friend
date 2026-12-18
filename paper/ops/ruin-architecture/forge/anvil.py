"""Read-only access to complete 1.21.1 terrain. No server, credentials or chunk generation."""

import io
import math
import sqlite3
import zlib
from pathlib import Path

import nbtlib
import numpy as np
import yaml

WORLDS = {"world": 1, "aincrad": 4}
AIR = frozenset(("air", "cave_air", "void_air"))
BOUNDS = (-64, 319)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(blob):
    import hashlib

    return hashlib.sha256(blob).hexdigest()


def region_key(cx, cz):
    return f"r.{cx // 32}.{cz // 32}.mca"


def slot(cx, cz):
    return ((cz & 31) * 32 + (cx & 31)) * 4


def unpack(words, n, bits):
    per = 64 // bits
    indices = np.arange(n, dtype=np.uint64)
    arr = np.asarray(words, dtype=np.uint64)
    require(len(words) == math.ceil(n / per), "invalid section length")
    return (
        (arr[indices // per] >> ((indices % per) * bits)) & np.uint64((1 << bits) - 1)
    ).astype(np.uint16)


def pack(values, bits):
    values = np.array(values, dtype=np.uint64).flatten()
    require(len(values) and int(values.max()) < 1 << bits, "palette overflow")
    per = 64 // bits
    padded = np.zeros(math.ceil(len(values) / per) * per, dtype=np.uint64)
    padded[: len(values)] = values
    words = np.bitwise_or.reduce(
        padded.reshape((-1, per)) << (np.arange(per, dtype=np.uint64) * bits), axis=1
    )
    return nbtlib.LongArray(words.view(np.int64))


def nbt_bytes(data):
    f = io.BytesIO()
    data.write(f, byteorder="big")
    return f.getvalue()


def extract(buf, cx, cz):
    pos = slot(cx, cz)
    entry = int.from_bytes(buf[pos : pos + 4], "big")
    if not entry:
        return None
    start = (entry >> 8) * 4096
    capacity = (entry & 255) * 4096
    size = int.from_bytes(buf[start : start + 4], "big")
    require(
        start >= 8192
        and start + capacity <= len(buf)
        and 1 < size <= capacity - 4
        and buf[start + 4] == 2,
        f"unsupported region record {cx},{cz}",
    )
    raw = zlib.decompress(buf[start + 5 : start + size + 4])
    parsed = nbtlib.File.parse(io.BytesIO(raw))
    require(parsed.get("xPos") == cx and parsed.get("zPos") == cz, "wrong chunk slot")
    return raw, parsed


def section_grid(st):
    pal = st["palette"]
    require(0 < len(pal) <= 4096, "invalid block palette")
    if len(pal) == 1:
        return np.zeros((16, 16, 16), dtype=np.uint16)
    indices = unpack(st["data"], 4096, max(4, (len(pal) - 1).bit_length()))
    require(indices.max() < len(pal), "unknown palette index")
    return indices.reshape((16, 16, 16))


def key(block):
    return str(block["Name"]).removeprefix("minecraft:")


def properties(block):
    return tuple(
        sorted((str(k), str(v)) for k, v in block.get("Properties", {}).items())
    )


class Column:
    def __init__(self, c):
        self.full = (
            c.get("Status") == "minecraft:full" and int(c.get("yPos", -999)) == -4
        )
        self.data = {}
        self.fixed = set()
        self.objects = {}
        self.ticks = set()
        if not self.full:
            return
        for tag in c.get("block_entities", ()):
            loc = tuple(int(tag[k]) for k in "xyz")
            self.objects[loc] = str(tag["id"])
            self.fixed.add(loc)
        for kind in ("block_ticks", "fluid_ticks"):
            for tick in c.get(kind, ()):
                loc = tuple(int(tick[k]) for k in "xyz")
                self.ticks.add(loc)
                self.fixed.add(loc)
        visited = set()
        for s in c["sections"]:
            require(int(s["Y"]) not in visited, "duplicate section")
            visited.add(int(s["Y"]))
            st = s.get("block_states")
            if not st:
                continue
            self.data[int(s["Y"])] = (
                [(key(b), properties(b)) for b in st["palette"]],
                section_grid(st),
            )
        self.surface = (
            unpack(c["Heightmaps"]["WORLD_SURFACE"], 256, 9)
            .astype(int)
            .reshape((16, 16))
            - 64
        )

    def at(self, x, y, z):
        if y // 16 not in self.data:
            return "missing", ()
        p, idx = self.data[y // 16]
        return p[idx[y & 15, z & 15, x & 15]]


class Snapshot:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.cache = {}
        self.last = None
        self.data = None
        self.catalog = (self.root / "plugins/AgentFriend/dungeons.yml").read_bytes()
        config = yaml.safe_load(self.catalog)
        require(config.get("schema-version") == 1, "site catalog version")
        self.sites = config["sites"]

    def column(self, w, cx, cz):
        require(w in WORLDS, "unexpected dimension")
        k = w, cx, cz
        if k not in self.cache:
            path = self.root / w / "region" / region_key(cx, cz)
            if self.last != path:
                self.data = path.read_bytes() if path.is_file() else None
                self.last = path
            chunk = extract(self.data, cx, cz) if self.data else None
            self.cache[k] = Column(chunk[1]) if chunk else None
        return self.cache[k]

    def at(self, w, x, y, z):
        col = self.column(w, x // 16, z // 16)
        return col.at(x, y, z) if col and col.full else ("missing", ())

    def block(self, w, x, y, z):
        return self.at(w, x, y, z)[0]

    def prior(self, w, box):
        """Do not infer a replaceable block from a user's name, a rollback flag or a material."""
        db = self.root / "plugins/CoreProtect/database.db"
        wal = db.with_name(db.name + "-wal")
        journal = db.with_name(db.name + "-journal")
        require(
            db.is_file()
            and all(not f.exists() or f.stat().st_size == 0 for f in (wal, journal)),
            "provide a stopped, checkpointed CoreProtect snapshot",
        )
        connection = sqlite3.connect(db.as_uri() + "?immutable=1&mode=ro", uri=True)
        try:
            wid = WORLDS[w]
            require(
                connection.execute(
                    "select world from co_world where rowid=?", (wid,)
                ).fetchone()
                == (w,),
                "unverified world history",
            )
            a, b, c, x, y, z = box
            query = (
                "select distinct x,y,z from co_block where wid=? and x between ? and ? and y between ? and ? "
                "and z between ? and ? and action!=3"
            )
            return set(connection.execute(query, (wid, a, x, b, y, c, z)))
        finally:
            connection.close()
