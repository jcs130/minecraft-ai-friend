"""Derive a public hall skeleton offline. No photograph, author, cupboard list, book or terrain map."""
import argparse, hashlib, json, zipfile
from pathlib import Path

SOURCE="f489d6274f4503a71eebe2f030cb61e39a6c2c6589ca23083ac1c9f8c6c9358c"

def make(source):
    if hashlib.sha256(source.read_bytes()).hexdigest()!=SOURCE:raise ValueError("unknown edition")
    with zipfile.ZipFile(source) as z:
        data=json.loads(z.read("hall.json"))
    record={"format":2,"banners":data["banners"],"signs":data["signs"],
            "barrels":[{k:v[k] for k in ("x","y","z")} for v in data["barrels"]],"frames":[]}
    for row in data["frames"]:
        shell={k:row[k] for k in ("x","y","z","face","turn","light")}
        it=row.get("item")
        if it:
            shell["item"]={"material":it["material"],"amount":1,"slot":0,"glow":it["glow"],
                           "name":it["name"] if it["map"]<0 else "","map":it["map"]}
        record["frames"].append(shell)
    body=json.dumps(record,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()
    if len(body)>8192 or any(k.encode() in body for k in
            ("owner","title","stacks","pages","生活_","萌萌","png","author","components","UUID")):
        raise ValueError("unexpected private data")
    return body

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("source",type=Path)
    parser.add_argument("out",type=Path)
    args=parser.parse_args()
    if args.out.resolve().is_relative_to(Path(__file__).resolve().parents[4]):
        raise ValueError("private staging outside repository required")
    body=make(args.source)
    with args.out.open("xb") as out:out.write(body)
    print("PASS public geometry and decorations alone",len(body),hashlib.sha256(body).hexdigest())
