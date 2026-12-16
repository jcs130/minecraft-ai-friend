"""Exercise glyph metrics and IVORY/secondary contrast against a worst-case white scene."""
import json,sys
from pathlib import Path
from zipfile import ZipFile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import lacquer
from pack import HERE,PACK,png

def light(color):
    def channel(v):
        s=v/255
        return s/12.92 if s<=.04045 else ((s+.055)/1.055)**2.4
    return sum(k*channel(v) for k,v in zip((.2126,.7152,.0722),color))

with ZipFile(HERE/"build"/PACK) as z:
    assert z.testzip() is None
    for k,value in lacquer.resources().items():assert z.read(k)==value
    p=json.loads(z.read('assets/qideng/font/lacquer.json'))['providers']
    assert len(p)==41 and len(p[-1]['advances'])==641
    assert not any(k.startswith("assets/minecraft/") for k in z.namelist())
    assert (HERE/"build"/PACK).read_bytes()==(HERE.parent/"cloud/release"/PACK).read_bytes()
    ratios=[]
    for mode in range(5):
        for j,rows in enumerate(lacquer.pieces(mode)):
            assert len(rows)==(27 if j<2 else 9)
            assert all(len(row)==608 for row in rows)
            assert any(row[-1] for row in rows)
            if j in (2,3):
                r,g,b,a=rows[0][116:120]
                assert 195<=a<245
                tint=light([v*a/255+255-a for v in (r,g,b)])
                for ink in ("fff4de","bcd3df","9ef1de","ffc5b1","ffdc91"):
                    ratios.append((light(bytes.fromhex(ink))+.05)/(tint+.05))
    print("PASS 5 themes, 40 tiles, 641 spacers, original fonts, 50 body contrasts; minimum",round(min(ratios),2))
    assert min(ratios)>=4.5
