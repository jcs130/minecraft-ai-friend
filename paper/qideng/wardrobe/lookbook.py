"""Build one offline field guide from our identity table and the actual Wardrobe geometry."""
import argparse
from base64 import b64encode
import hashlib
import json
from pathlib import Path
import re

import models

HERE=Path(__file__).resolve().parent
SKY=HERE.parent/"cloud/src/main/java/org/qiandengji/hudpilot/SkyRole.java"


def portraits():
    # Fail the build if a Java record no longer matches the island garment it belongs to.
    source=SKY.read_text("utf8")
    names=re.findall(r'^\s+(\w+)\("([^"]+)","([^"]+)",[^\n]*\n\s+"[^"]+","([^"]+)"\)',source,re.M)
    tales=re.findall(r'case (\w+) -> portrait\("([^"]+)","([^"]+)",\s*"([^"]+)",\s*"([^"]+)",(\w+),"[^"]+"\);',source)
    assert len(tales)==len(names)==len(models.ISLAND)==6
    bios={actor:(name,job,identity) for actor,name,job,identity in names}
    result={}
    for actor,place,temper,story,wish,friend in tales:
        key=actor.lower()
        name,job,identity=bios[actor]
        assert models.ISLAND[key][:2]==(name,job)
        assert friend in bios
        result[key]=(place,temper,identity+story,wish,friend.lower())
    assert result.keys()==models.ISLAND.keys()
    return result


def catalog():
    at=portraits()
    catalog=(HERE.parent/"cloud/speech/cast.tsv").read_text("utf8").splitlines()[1:]
    cast={c[0]:c for row in catalog if (c:=row.split("\t"))[0]!="-"}
    assert len(cast)==len(set(c[3] for c in cast.values()))==40
    files=[]
    palettes=set()
    styles={
        "jade":("竹青与浅金","竹色的短披肩，配一根绕到身后的发绳。衣襟和扣子用上了码头灯下的暖黄。"),
        "maple":("枫红与蜜色","红叶色的披肩配成对的发结。转到背面，可以找到一面小小的旗帜。"),
        "dusk":("靛蓝与琥珀","深蓝长衣带一顶渡船帽，披风上缝着风帆。走动时留意身后的两片长摆。")
    }
    for i,key in enumerate((*models.RESIDENTS,*models.LOOKS,*models.PARTNERS),1):
        if key in models.LOOKS:
            name,origin,badge,colors,hair=models.LOOKS[key]
            job=origin+"行装"
            town="行旅衣装"
            place=origin
            temper,story=styles[key]
            wish=friend=voice=gender=""
            action="/ysm wear "+key
        elif key in models.PARTNERS:
            row,_=models.PARTNERS[key]
            _,name,job,town,temper,story,wish,friend,badge,colors,_,marker=row
            place=town
            gender="男" if marker=="male" else "女"
            voice=""
            action="/伙伴"
        else:
            row,_=models.RESIDENTS[key]
            _,name,job,town,temper,story,wish,friend,badge,colors,_,marker=row
            gender,voice=cast[key][1],cast[key][3]
            if key not in at:
                assert marker=={"男":"male","女":"female"}[gender]
            place=town
            if key in at:
                place,temper,story,wish,friend=at[key]
            action="/folk "+name
        archive=models.outfit(key)
        texture=archive["cloth.png"]
        assert texture.startswith(b"\x89PNG") and texture not in palettes
        palettes.add(texture)
        bones=json.loads(archive["main.json"])["minecraft:geometry"][0]["bones"]
        moves=json.loads(archive["main.animation.json"])["animations"]
        files.append(dict(id=key,n=i,name=name,job=job,town=town,place=place,temper=temper,story=story,wish=wish,
                          friend=friend,voice=voice,gender=gender,cmd=action,style=models.SHAPE[key],crest=models.clothes.CRESTS[badge],
                          palette=colors.split(),texture=b64encode(texture).decode("ascii"),bones=bones,
                          poses={name:moves[name] for name in ("idle","walk","run","sneak")}))
    assert len({x["name"] for x in files})==len(files)==49
    for item in files[:40]:
        assert item["friend"] in models.RESIDENTS and item["voice"]==cast[item["id"]][3]
    return files


def make():
    values=json.dumps(catalog(),ensure_ascii=False,separators=(",",":")).replace("<","\\u003c")
    page=(HERE/"lookbook.html").read_text("utf8")
    assert page.count("/*ROSTER*/")==1
    return page.replace("/*ROSTER*/",values).encode("utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("output",type=Path,nargs="?",default=HERE/"build"/"lookbook.html")
    dest=parser.parse_args().output
    if dest.suffix.lower()!=".html" or dest.resolve()==(HERE/"lookbook.html").resolve():
        raise SystemExit("Choose a separate output HTML file")
    data=make()
    dest.parent.mkdir(exist_ok=True,parents=True)
    dest.write_bytes(data)
    print("PASS 40 residents + 3 travel looks + 6 personal companions",len(data),hashlib.sha256(data).hexdigest())
