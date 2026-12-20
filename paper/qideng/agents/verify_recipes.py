"""Cross-check the bounded recipe table against the pinned vanilla server, without starting it."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile
from host.recipes import BOOK

BASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(BASE))
from build import VANILLA


def check(cache):
    outer=cache/"cache/mojang_26.3.jar"
    if not outer.is_file():
        outer=cache/"mojang_26.3.jar"
    if hashlib.sha256(outer.read_bytes()).hexdigest()!=VANILLA:
        raise ValueError("unverified server bundle")
    with zipfile.ZipFile(outer) as archive:
        digest,version,filename=archive.read("META-INF/versions.list").decode().strip().split("\t")
        data=archive.read("META-INF/versions/"+filename)
    if version!="26.3" or hashlib.sha256(data).hexdigest()!=digest:
        raise ValueError("server byte mismatch")
    with zipfile.ZipFile(io.BytesIO(data)) as server:
        def load(kind,id):
            assert id.startswith("minecraft:")
            return json.loads(server.read("data/minecraft/"+kind+"/"+id.split(":")[1]+".json"))

        def choices(source):
            if isinstance(source,list):
                return set.union(*(choices(x) for x in source))
            if not source.startswith("#"):
                return {source}
            result=set()
            for child in load("tags/item",source[1:])["values"]:
                result.update(choices(child))
            return result

        for item,plan in BOOK.items():
            native=load("recipe",item)
            assert native["result"]["id"]==plan.item and native["result"].get("count",1)==plan.amount, item
            if native["type"]=="minecraft:crafting_shapeless":
                inputs=[c for row in plan.pattern for c in row if c]
                required=sorted(map(choices,native["ingredients"]),key=len)
                for allowed in required:
                    chosen=next((i for i in inputs if i in allowed),None)
                    assert chosen is not None,item
                    inputs.remove(chosen)
                assert not inputs,item
                continue
            assert native["type"]=="minecraft:crafting_shaped" and len(plan.pattern)==len(native["pattern"]),item
            for ours,theirs in zip(plan.pattern,native["pattern"]):
                assert len(ours)==len(theirs),item
                for block,key in zip(ours,theirs):
                    assert (block=="" if key==" " else block in choices(native["key"][key])),item
    print("PASS",len(BOOK),"recipe shapes, input tags and output counts for",version)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache",type=Path,default=BASE/".lab")
    if not __debug__:
        parser.error("verification requires assertions")
    check(parser.parse_args().cache)
