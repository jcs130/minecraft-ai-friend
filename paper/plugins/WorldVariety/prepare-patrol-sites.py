"""Generate hints from a cold overworld snapshot. No live writes and no player names.

Each row is a possible *search coordinate*, never an authorization. Production
must run the native finder and the live protection/history checks on every try.
"""
import argparse
from collections import Counter
from functools import lru_cache
import io
import math
from pathlib import Path
import random
import sqlite3
import zlib

import nbtlib
import numpy as np
import yaml

FLOOR = set("grass_block dirt coarse_dirt rooted_dirt podzol stone andesite diorite granite sand sandstone gravel clay snow_block".split())
AIR = set("air cave_air short_grass tall_grass fern large_fern snow poppy dandelion cornflower oxeye_daisy azure_bluet allium".split())


def chunk(region, x, z):
    path = region / f"r.{x // 32}.{z // 32}.mca"
    if not path.is_file():
        return None
    with path.open("rb") as f:
        f.seek(4 * ((x % 32) + 32 * (z % 32)))
        pos = int.from_bytes(f.read(4), "big")
        if not pos:
            return None
        f.seek((pos >> 8) * 4096)
        n = int.from_bytes(f.read(4), "big")
        if not (1 < n <= (pos & 255) * 4096 - 4):
            return None
        b = f.read(n)
        if len(b) != n or b[0] not in (1, 2, 3):
            return None
        data = b[1:] if b[0] == 3 else zlib.decompress(b[1:], wbits=47)
    value = nbtlib.File.parse(io.BytesIO(data))
    if (value.get("Status") not in ("full", "minecraft:full") or value.get("xPos") != x
            or value.get("zPos") != z):
        return None
    return value


def decode(words, count, bits):
    per = 64 // bits
    i = np.arange(count, dtype=np.uint64)
    return ((np.asarray(words, dtype=np.uint64)[i // per] >> ((i % per) * bits))
            & np.uint64((1 << bits) - 1)).astype(int)


def has_structure(nbt, protected):
    st = nbt.get("structures")
    if st is None:
        return True
    def authored(key):
        return key in protected or key.partition(":")[0] in protected
    return (any(len(refs) and authored(str(k)) for k,refs in st.get("References", {}).items())
            or any(authored(str(k)) and str(x.get("id", "")) != "INVALID" for k,x in st.get("starts", {}).items()))


def height(nbt):
    arr = nbt.get("Heightmaps", {}).get("WORLD_SURFACE")
    if arr is None or len(arr) != 37:
        return None
    return decode(arr, 256, 9).reshape((16, 16)) - 64


def surface(nbt, h):
    # Decode the top of each column just once. 0=unsafe (including unknowns,
    # modded block names and missing sections), 1=ground, 2=natural headroom.
    lo, hi = int(h.min())-6, int(h.max())+1
    if lo < -64 or hi > 310:
        return np.zeros((16,16), dtype=np.int16)
    volume = np.zeros((hi-lo, 16, 16), dtype=np.uint8)
    for sec in nbt["sections"]:
        y = int(sec["Y"]) * 16
        if y >= hi or y+16 <= lo or "block_states" not in sec:
            continue
        st = sec["block_states"]
        names = [str(b["Name"]).removeprefix("minecraft:") for b in st["palette"]]
        lut = np.array([1 if v in FLOOR else 2 if v in AIR else 0 for v in names], dtype=np.uint8)
        a, b = max(y, lo), min(y+16, hi)
        volume[a-lo:b-lo] = lut[0] if len(lut) == 1 else lut[decode(
            st["data"], 4096, max(4, (len(lut)-1).bit_length()))].reshape(16, 16, 16)[a-y:b-y]
    ij = np.indices(h.shape)
    top = np.zeros_like(h, dtype=np.int16)
    for dy in (0,1,2):
        idx = h - lo - dy
        mask = np.logical_and.reduce([volume[idx-d, ij[0], ij[1]] == 1 for d in (1,2,3)] +
                                     [volume[idx+d, ij[0], ij[1]] == 2 for d in range(dy)])
        top[mask] = h[mask]-dy
    return top


def occupied(db, world, sx, sz, limit):
    conn = sqlite3.connect(db.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        ids = list(conn.execute("SELECT id FROM co_world WHERE world=?", (world,)))
        if len(ids) != 1:
            raise ValueError("CoreProtect world id unavailable")
        # Keep anonymous column totals for early rejection. Requery the authoritative
        # journal at launch. Never copy player ids, chats or private block metadata.
        rows = conn.execute("""
          SELECT b.x,b.z,COUNT(*),
                 MAX(CASE WHEN u.user IN ('#vine','#water','#lava','#amethyst','#gravity','#enderman')
                          THEN b.y ELSE 100000 END) FROM co_block b LEFT JOIN co_user u ON b.user=u.id
          WHERE b.wid=? AND b.action=1 AND b.x BETWEEN ? AND ? AND b.z BETWEEN ? AND ?
          GROUP BY b.x, b.z""", (ids[0][0],sx-limit,sx+limit,sz-limit,sz+limit))
        cells = {}
        for x,z,n,y in rows:
            cells.setdefault((x//16,z//16), []).append((x,z,n,y))
        return cells
    finally:
        conn.close()


def prepare(source, output, count, seed):
    path = source / "world"
    if Path(output).resolve().is_relative_to(source.resolve()):
        raise ValueError("Output must be outside the snapshot")
    data = nbtlib.load(path / "level.dat")["Data"]
    sx, sz = int(data["SpawnX"]), int(data["SpawnZ"])
    config = yaml.safe_load((source/"plugins/OlEncounters/config.yml").read_text(encoding="utf-8-sig"))
    find = config["location-finder"]["advanced-search"]
    loc = config["meteor-types"]["small"]["location"]
    near, far = int(loc["min-distance-from-spawn"]), int(loc["max-distance-from-spawn"])
    if find["allow-chunk-generation"] or not 0 < near < far <= 5000:
        raise ValueError("Unsupported generation/distance policy")
    blocked = occupied(source / "plugins/CoreProtect/database.db", "world", sx, sz, far+64)
    config = yaml.safe_load((source/"plugins/AgentFriend/structure-protection.yml").read_text(encoding="utf-8-sig"))
    protected = set(config["namespaces"] + config["structures"])
    candidates = []
    for x in range((sx-far)//16, (sx+far)//16+1):
        for z in range((sz-far)//16, (sz+far)//16+1):
            if near+1 < math.hypot(x*16+8-sx, z*16+8-sz) < far-1:
                candidates.append((x,z))
    random.Random(seed).shuffle(candidates)
    reasons = Counter()
    hints = []

    @lru_cache(maxsize=600)
    def columns(x,z):
        v = chunk(path/"region",x,z)
        if v is None:
            return None
        h = height(v)
        if h is None:
            return None
        levels = np.zeros_like(h,dtype=np.int16) if has_structure(v,protected) else surface(v,h)
        return (h,levels)

    # Region order keeps adjacent columns in cache, shuffle final hints for variety.
    candidates.sort(key=lambda c: (c[0]//8, c[1]//8))
    for cx,cz in candidates:
        if any((cx*16+8-a[0])**2 + (cz*16+8-a[2])**2 < 80**2 for a in hints):
            reasons["near_hint"] += 1
            continue
        mid = columns(cx,cz)
        if mid is None or not mid[1].any():
            reasons["absent_or_structure"] += 1
            continue
        adjacent = [[columns(cx+i,cz+j) for i in range(-1,2)] for j in range(-1,2)]
        if any(v is None for row in adjacent for v in row):
            reasons["edge"] += 1
            continue
        tops = np.block([[v[1] for v in row] for row in adjacent])
        windows = np.lib.stride_tricks.sliding_window_view(tops, (13,13))[10:26,10:26]
        safe = ((mid[1] > 0) & (windows.min(axis=(-1,-2)) >= mid[1]-1)
                & (windows.max(axis=(-1,-2)) <= mid[1]+1) & (windows.min(axis=(-1,-2)) > 0))
        # A 13 x 13 battle must fit in the sampled chunk. The native
        # validator does not promise to load all neighbouring chunks.
        safe[:6,:] = safe[10:,:] = safe[:,:6] = safe[:,10:] = False
        if not safe.any():
            reasons["footprint"] += 1
            continue
        priors = [col for i in range(-2,3) for j in range(-2,3) for col in blocked.get((cx+i,cz+j),())]
        last = "history"
        for lz,lx in sorted(np.argwhere(safe).tolist(), key=lambda t:sum(abs(d-8) for d in t)):
            x,y,z = cx*16+lx,int(mid[1][lz,lx]),cz*16+lz
            if not near+1 < math.hypot(x-sx,z-sz) < far-1:
                continue
            local = [(n,py) for px,pz,n,py in priors if abs(x-px)<=24 and abs(z-pz)<=24]
            if any(py>=y-24 for n,py in local) or sum(n for n,py in local)>512:
                continue
            # The native search needs the wider generated footprint as well.
            last = "terrain"
            if any(columns(a,b) is None for a in range((x-19)//16,(x+19)//16+1)
                   for b in range((z-19)//16,(z+19)//16+1)):
                continue
            hints.append([x,y,z])
            break
        else:
            reasons[last] += 1
    random.Random(seed).shuffle(hints)
    hints = hints[:count]
    print(f"eligible={len(hints)} visited={len(candidates)} excluded={dict(reasons)}")
    if not hints:
        raise ValueError("No pre-screened candidates; verify the snapshot and native settings")
    with Path(output).open("x", encoding="utf-8") as f:
        yaml.safe_dump({"schema":1,"world":"world","spawn":[sx,sz],"candidates":hints},
                       f,sort_keys=False,default_flow_style=None)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path, help="Offline server directory, including world/ and plugins/")
    parser.add_argument("output", type=Path)
    parser.add_argument("--count", type=int, default=96, choices=range(1,257),metavar="1..256")
    parser.add_argument("--seed", type=int, default=1215)
    a = parser.parse_args()
    prepare(a.snapshot,a.output,a.count,a.seed)
