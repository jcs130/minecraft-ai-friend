"""Read only the exhibits in the original hall. Run offline with nbtlib.

The .qmh projection contains four original PNG tiles and plain, inert display data.
The .qmc conservation copy stays offline with the owner. No world or account DB.
"""
import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import zipfile
import zlib
import nbtlib

BOX=(-498,64,-509,-480,76,-495)
SHIFT=(449,8,486)
KINDS={"item_frame","glow_item_frame","barrel","banner","sign","bed","beacon"}
TILES={54:(-46,76,-15),55:(-46,76,-16),56:(-46,75,-15),57:(-46,75,-16)}
PHOTO="生活_1024_204206"


def checked(path,root):
    real=path.resolve(strict=True)
    if path!=real or not real.is_relative_to(root) or not real.is_file():raise ValueError("unexpected source")
    return real


def chunk(root,kind,cx,cz):
    f=root/"world"/kind/f"r.{cx//32}.{cz//32}.mca"
    if not f.exists():return None
    with checked(f,root).open("rb") as stream:
        stream.seek(4*((cx&31)+32*(cz&31)))
        off=int.from_bytes(stream.read(3),"big")
        count=int.from_bytes(stream.read(1),"big")
        if not off:return None
        if off<2:raise ValueError("bad sector")
        stream.seek(off*4096)
        size=int.from_bytes(stream.read(4),"big")
        if not 1<size<=count*4096-4 or stream.read(1)!=b"\2":raise ValueError("bad record")
        raw=stream.read(size-1)
        if len(raw)!=size-1:raise ValueError("short read")
    dec=zlib.decompressobj()
    buf=dec.decompress(raw,16<<20)
    if not dec.eof or dec.unused_data:raise ValueError("bad compression")
    return nbtlib.File.parse(io.BytesIO(buf))


def exhibits(root):
    x,y,z,X,Y,Z=BOX
    for area in ("entities","region"):
        for cx in range(x//16-1,X//16+2):
            for cz in range(z//16-1,Z//16+2):
                if area=="region" and not (x//16<=cx<=X//16 and z//16<=cz<=Z//16):continue
                data=chunk(root,area,cx,cz)
                if data is None:continue
                for obj in data.get("Entities" if area=="entities" else "block_entities",[]):
                    kind=str(obj["id"]).removeprefix("minecraft:")
                    if kind not in KINDS:continue
                    pos=tuple(int(obj[key]) for key in (("TileX","TileY","TileZ") if area=="entities" else "xyz"))
                    if all(BOX[i]<=pos[i]<=BOX[i+3] for i in range(3)):
                        yield kind,tuple(p+d for p,d in zip(pos,SHIFT)),obj


def plain(obj):
    # Never relay text components, translation keys, hover or click events.
    if isinstance(obj,str):return obj
    if isinstance(obj,list):return "".join(map(plain,obj))
    if isinstance(obj,dict):return plain(obj.get("text",""))+plain(obj.get("extra",[]))
    return ""


def label(raw,limit):
    if not raw:return ""
    try:value=plain(json.loads(str(raw)))
    except ValueError:value=str(raw)
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f§]","",value)[:limit]


def compact(item):
    kind=str(item["id"]).removeprefix("minecraft:")
    if not re.fullmatch(r"[a-z0-9_]+",kind):raise ValueError("item")
    c=item.get("components",{})
    entry=dict(material=kind,amount=int(item.get("count",1)),slot=int(item.get("Slot",0)),
        name=label(c.get("minecraft:custom_name",""),72),glow="minecraft:enchantments" in c,
        map=int(c.get("minecraft:map_id",-1)))
    book=c.get("minecraft:written_book_content")
    if book:
        entry["pages"]=[label(p["raw"],1800) for p in book["pages"]]
        if len(entry["pages"])!=5 or not all(entry["pages"]):raise ValueError("book pages")
    return entry


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pack(entries):
    stream=io.BytesIO()
    with zipfile.ZipFile(stream,"w",compression=zipfile.ZIP_STORED) as archive:
        for name,data in sorted(entries.items()):
            inf=zipfile.ZipInfo(name,(2026,1,1,0,0,0))
            inf.create_system=3
            inf.external_attr=0o100600<<16
            archive.writestr(inf,data)
    return stream.getvalue()


def photos(root):
    folder=root/"plugins/ImageFrame/data/28"
    meta=json.loads(checked(folder/"data.json",root).read_text("utf-8"))
    if (meta["name"],meta["type"],meta["width"],meta["height"])!=(PHOTO,"imageframe:url_static",2,2):
        raise ValueError("original composite not found")
    files={}
    for i,part in enumerate(meta["mapdata"]):
        if part["image"]!=f"{i}.png" or part["mapid"]!=54+i or i>3:raise ValueError("unexpected source tile")
        data=checked(folder/part["image"],root).read_bytes()
        if len(data)>3_000_000 or data[:8]!=b"\x89PNG\r\n\x1a\n" or struct.unpack(">II",data[16:24])!=(768,768):
            raise ValueError("tile dimensions")
        files[part["image"]]=data
    if len(files)!=4:raise ValueError("incomplete wall")
    return files


def capture(root):
    hall=dict(format=1,owner="萌萌",title=PHOTO,frames=[],signs=[],banners=[],barrels=[])
    parts=photos(root)
    conserve={}
    locations={}
    counts=Counter()
    for kind,p,obj in sorted(exhibits(root),key=lambda row:row[1]):
        counts[kind]+=1
        row=dict(x=p[0],y=p[1],z=p[2])
        if kind.endswith("frame"):
            it=compact(obj["Item"]) if obj.get("Item") else None
            if it and it["map"]>=0:locations[it["map"]]=p
            hall["frames"].append(row|dict(face=int(obj["Facing"]),light=kind=="glow_item_frame",
                turn=int(obj.get("ItemRotation",0)),item=it))
            fields=("id","TileX","TileY","TileZ","Facing","Item","ItemRotation","Invisible","Fixed")
        elif kind=="barrel":
            stacks=[compact(t) for t in obj["Items"]]
            if len({v["slot"] for v in stacks})!=len(stacks):raise ValueError("duplicate slot")
            hall["barrels"].append(row|dict(stacks=stacks))
            fields=("id","x","y","z","Items","CustomName")
        elif kind=="sign":
            for side in ("front","back"):
                row[side]=[label(msg,28) for msg in obj[side+"_text"]["messages"]]
            hall["signs"].append(row)
            fields=("id","x","y","z","front_text","back_text","is_waxed")
        elif kind=="banner":
            row["patterns"]=[dict(pattern=str(g["pattern"]).removeprefix("minecraft:"),color=str(g["color"])) for g in obj["patterns"]]
            hall["banners"].append(row)
            fields=("id","x","y","z","patterns","components")
        else:
            fields=("id","x","y","z","Levels")
        raw=io.BytesIO()
        nbtlib.File({k:obj[k] for k in fields if k in obj}).write(raw)
        conserve[f"{kind}_{p[0]}_{p[1]}_{p[2]}.nbt"]=raw.getvalue()
    if counts!=Counter(item_frame=4,glow_item_frame=3,sign=4,banner=4,barrel=3,beacon=1,bed=2) or locations!=TILES:
        raise ValueError("unexpected hall layout")
    barrel_maps=[v["map"] for barrel in hall["barrels"] for v in barrel["stacks"] if v["map"]>=0]
    if barrel_maps!=[3]:raise ValueError("unknown barrel map")
    m=nbtlib.load(checked(root/"world/data/map_3.dat",root))["data"]
    raw=io.BytesIO()
    nbtlib.File({k:m[k] for k in ("colors","xCenter","zCenter","dimension","scale","locked")}).write(raw)
    conserve["map_3.nbt"]=raw.getvalue()
    if len(m["colors"])!=16384:raise ValueError("map length")
    parts["cartography.bin"]=m["colors"].tobytes()
    parts["hall.json"]=json.dumps(hall,ensure_ascii=False,separators=(",",":"),sort_keys=True).encode()
    raw=pack(parts)
    conserve["hall.qmh"]=raw
    conserve["SHA256SUMS"]="".join(sha(d)+"  "+f+"\n" for f,d in sorted(conserve.items())).encode()
    return raw,pack(conserve),hall


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--snapshot",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    source=args.snapshot.resolve(strict=True)
    output=args.output.absolute()
    if output.is_relative_to(source) or output.is_relative_to(Path(__file__).resolve().parents[4]):
        raise ValueError("use an owner-only folder outside the source and repository")
    if output.resolve()!=output or output.exists():raise ValueError("fresh output required")
    raw,copy,hall=capture(source)
    if (raw,copy)!=capture(source)[:2]:raise ValueError("inconsistent snapshot")
    output.mkdir(mode=0o700)
    for name,data in (("hall.qmh",raw),("owner.qmc",copy)):
        with (output/name).open("xb") as f:f.write(data)
        with zipfile.ZipFile(output/name) as z:
            if z.testzip() is not None:raise ValueError("bad CRC")
        print(name,sha(data),len(data))
    items=[t for b in hall["barrels"] for t in b["stacks"]]
    print("PASS hall 7 frames, four original tiles, four signs and four banners",
        "slots",len(items),"items",sum(i["amount"] for i in items),"book pages",sum(len(t.get("pages",[])) for t in items))


if __name__=="__main__":main()
