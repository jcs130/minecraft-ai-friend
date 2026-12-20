"""Offline vanilla palette reader. Only block-state names and properties leave the input chunk."""
from pathlib import Path
import io
import gzip
import zlib
from functools import lru_cache
from collections import Counter

import nbtlib
import numpy as np


class World:
    def __init__(self, directory, *, optional=False):
        self.root = Path(directory)
        if not (self.root/"region").is_dir():
            raise FileNotFoundError(directory)
        self.palette = ["air"]
        self.index = {"air": 0}
        self.optional = optional

    def _intern(self, tag):
        name = str(tag if isinstance(tag,str) else tag.get("Name",tag.get("id",tag.get(""))))
        name = name.removeprefix("minecraft:")
        props = None if isinstance(tag,str) else tag.get("Properties",tag.get("properties"))
        if props:
            name += "[" + ",".join(f"{k}={props[k]}" for k in sorted(props)) + "]"
        if name not in self.index:
            self.index[name] = len(self.palette)
            self.palette.append(name)
        return self.index[name]

    def raw(self, cx, cz):
        path = self.root/"region"/f"r.{cx//32}.{cz//32}.mca"
        if self.optional and not path.exists():
            return None
        with path.open("rb") as stream:
            stream.seek(((cx&31) + 32*(cz&31))*4)
            sector = int.from_bytes(stream.read(3),"big")
            pages = int.from_bytes(stream.read(1),"big")
            if not sector and self.optional:
                return None
            if sector<2:
                raise ValueError(f"missing {cx},{cz}")
            stream.seek(sector*4096)
            size = int.from_bytes(stream.read(4),"big")
            marker = stream.read(1)
            if marker!=b"\x02" or not 1<size<=pages*4096-4:
                raise ValueError(f"unsupported storage in {cx},{cz}")
            raw = stream.read(size-1)
            if len(raw)!=size-1:
                raise ValueError("short data")
            return raw

    @lru_cache(maxsize=128)
    def chunk(self, cx, cz):
        # No entities, inventories, POI, commands, or player data in the cache or output.
        raw = self.raw(cx,cz)
        if raw is None:
            return None
        chunk = nbtlib.File.parse(io.BytesIO(zlib.decompress(raw)))
        if (int(chunk["xPos"]),int(chunk["zPos"])) != (cx,cz):
            raise ValueError("position mismatch")
        result = np.zeros((384,16,16), np.uint16)
        for section in chunk["sections"]:
            offset = int(section["Y"])*16+64
            if offset<0 or offset>=384 or "block_states" not in section:
                continue
            states = section["block_states"]
            table = np.array([self._intern(s) for s in states["palette"]],np.uint16)
            if len(table)==1:
                result[offset:offset+16] = table[0]
                continue
            width = max(4,(len(table)-1).bit_length())
            per = 64//width
            data = np.asarray(states["data"],dtype=">i8").view(">u8").astype(np.uint64)
            code = ((data[:,None] >> (np.arange(per,dtype=np.uint64)*width)) & ((1<<width)-1)).ravel()[:4096]
            result[offset:offset+16] = table[code].reshape((16,16,16))
        return result

    def box(self, coords):
        x,y,z,X,Y,Z = coords
        if not (-64<=y<=Y<320 and x<=X and z<=Z):
            raise ValueError(coords)
        result = np.zeros((Y-y+1,Z-z+1,X-x+1),np.uint16)
        for cx in range(x//16,X//16+1):
            for cz in range(z//16,Z//16+1):
                section = self.chunk(cx,cz)
                if section is None:
                    raise ValueError(f"unavailable {cx} {cz}")
                i, j = max(x,16*cx), max(z,16*cz)
                a, b = min(X+1,16*cx+16), min(Z+1,16*cz+16)
                result[:,j-z:b-z,i-x:a-x] = section[y+64:Y+65,j-16*cz:b-16*cz,i-16*cx:a-16*cx]
        return result

    def block(self,x,y,z):
        return self.palette[self.chunk(x//16,z//16)[y+64,z%16,x%16]]

    def count(self,coords):
        a = self.box(coords)
        return Counter({self.palette[i]:int(c) for i,c in enumerate(np.bincount(a.ravel())) if c})


def cells(world,bounds,match):
    x,y,z,*_=bounds
    blocks=world.box(bounds)
    allowed=np.array([match(name) for name in world.palette],bool)
    for j,k,i in zip(*np.where(allowed[blocks])):
        yield (x+int(i),y+int(j),z+int(k)),world.palette[blocks[j,k,i]]
