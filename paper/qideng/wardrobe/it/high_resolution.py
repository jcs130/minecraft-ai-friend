"""A generated calibration fixture. No texture from a client, player or previous server is needed."""
import argparse
import json
from pathlib import Path
import random
import struct
import tempfile
import zlib
from owner_art import art,run,outfit

def chart():
    # Pseudorandom swatches ensure the test exercises transport of multiple full segments.
    rng=random.Random(777)
    def block(tag,data):
        return struct.pack(">I",len(data))+tag+data+struct.pack(">I",zlib.crc32(tag+data))
    def line(y):
        stitch=bytes((32,100+(y//128)%6*16,140)) if y%32 else bytes((240,188,103))
        return b'\0'+(rng.randbytes(2048*3) if y>1983 else stitch*2048)
    pixels=b''.join(line(y) for y in range(2048))
    return (b"\x89PNG\r\n\x1a\n"+block(b'IHDR',struct.pack(">IIBBBBB",2048,2048,8,2,0,0,0))
            +block(b'IDAT',zlib.compress(pixels,9))+block(b'IEND',b''))

def sample(home,extra):
    parts=outfit("buddy2")
    geo=json.loads(parts['main.json'])
    shape=geo["minecraft:geometry"][0]
    shape["description"]["texture_height"]=128
    # Simulate a densely divided, articulated outfit with a 2048x2048 atlas.
    cubes=[]
    for i in range(1760):
        cubes.append(dict(origin=[-4+i%40*.2,14+i//40*.2,-2.3],size=[.18,.18,.06],
                          uv=dict(north=dict(uv=[i%40,64+i//40],uv_size=[1,1]))))
    shape["bones"].append(dict(name="cloth_calibration",parent=shape["bones"][0]["name"],
                               pivot=[0,18,0],cubes=cubes))
    (home/"swatch.png").write_bytes(chart())
    (home/"body.json").write_text(json.dumps(geo),"utf-8")
    models=[dict(source=".",name="织锦样衣",credit="栖灯 · 本地校验用",gender="通用",
                 geometry="body.json",texture="swatch.png")]
    if extra:
        source=json.loads(extra.read_text("utf8"))
        assert len(source["models"])==1
        models.extend(source["models"])
    (home/"plan.json").write_text(json.dumps(dict(models=models)),"utf-8")

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--cache",type=Path,required=True)
    p.add_argument("--output",type=Path,help="fresh private directory for optional matching Fabric test")
    p.add_argument("--extra",type=Path,help="optional single locally authored drone entry with absolute source")
    args=p.parse_args()
    cache=args.cache.resolve(strict=True)
    with tempfile.TemporaryDirectory() as d:
        home=Path(d)
        sample(home,args.extra)
        collection=args.output.resolve() if args.output else home/'collection'
        art.compile_pack(home/'plan.json',collection,cache)
        assert max(f.stat().st_size for f in collection.glob("*.bin"))>350000
        run(home,cache,collection)
        print("PASS 2048 atlas, dense mesh, full cache reconstruction",flush=True)
