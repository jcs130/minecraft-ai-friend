"""Original lantern folio, encoded as bitmap glyphs for the vanilla 26.3 dialog."""
import json
import sys
from pathlib import Path
import struct

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "wardrobe"))
import models
from pack import png


GOLD, LIGHT, INK = "b28655", "f6ce86", "0b1a24"


class Tile:
    def __init__(self, w, h):
        self.rows = [bytearray(w*4) for _ in range(h)]
        self.w, self.h = w, h

    def rect(self, x, y, w, h, color):
        if isinstance(color, str):
            color = bytes.fromhex(color) + b"\xff"
        if x >= self.w or y >= self.h or w < 1 or h < 1:
            return
        x1, x2 = max(x, 0), min(x+w, self.w)
        if x1 >= x2:
            return
        for r in range(max(y, 0), min(y+h, self.h)):
            self.rows[r][x1*4:x2*4] = bytes(color)*(x2-x1)

    def box(self, x, y, w, h, color, cut=1):
        self.rect(x+cut, y, w-2*cut, h, color)
        self.rect(x, y+cut, w, h-2*cut, color)
        for n in range(1, cut):
            self.rect(x+n, y+cut-n, w-2*n, h-2*(cut-n), color)

    def star(self, x, y, color, size=2):
        for i in range(-size, size+1):
            self.rect(
                x-(size-abs(i)), y+i, 1+2*(size-abs(i)), 1, color)


def frame():
    t = Tile(300, 162)
    for n, color in enumerate(("081821", GOLD, "212b2e", INK, "425253", "122835")):
        t.box(n, n, 300-2*n, 162-2*n, color, 7-n)
    for y in range(6, 156):
        t.rect(6, y, 288, 1, bytes((18-y//25, 45-y//11, 56-y//10, 255)))
    for x, dx in [(7,1), (292,-1)]:
        for y, dy in [(7,1), (154,-1)]:
            for i in range(12):
                for u,v in ((i,0),(0,i)):
                    t.rect(x+dx*u,y+dy*v,1,1,LIGHT if i%6 == 0 else GOLD)
            t.star(x,y,LIGHT,2)
    for n,c in enumerate(("06141d",GOLD,"0d1e22")):
        t.rect(7+n, 7+n, 98-2*n, 148-2*n, c)
    for y in (47,93):
        t.rect(116, y, 170, 1, "466062")
        for x in (116,286):
            t.star(x,y,GOLD,1)
        t.rect(195,y,13,1,"112632")
        t.star(201,y,LIGHT,2)
        t.star(196,y,GOLD,1)
        t.star(206,y,GOLD,1)
    # Small crossed gold knots, flanking the name.
    for x in (123,279):
        t.star(x,21,GOLD,3)
        t.star(x,21,INK,2)
        t.star(x,21,LIGHT,1)
    return t.rows


ICONS = [
    [0,126,129,165,129,126,32,64], [16,56,84,186,85,56,20,16],
    [124,130,186,162,146,130,124,32], [24,36,36,165,153,66,60,24],
    [24,36,36,24,66,129,129,126], [0,0,0,219,219,0,0,0],
    [16,56,84,146,84,56,16,16], [0,126,66,60,24,60,66,126],
    [0,255,129,189,129,189,129,255],
]


def button(i):
    t=Tile(55,17)
    accent=i==0 or i==6
    t.box(0,0,55,17,"05161b",3)
    t.box(0,0,55,16,"ffda90" if accent else "42746e",3)
    t.box(1,1,53,14,"e8b96e" if accent else "1e4647",2)
    t.rect(3,1,49,1,"ffdb91" if accent else "2b5452")
    for y,r in enumerate(ICONS[i]):
        for x in range(8):
            if r & (128>>x):
                t.rect(5+x,4+y,1,1,"5a3c29" if accent else "97e0c4")
    return t.rows


def resources():
    files={}
    providers=[]
    def glyph(name, rows, code, top):
        file=f"folio/{name}.png"
        assert len(rows)<=256 and len(rows[0])<=1024 and all(len(r)==len(rows[0]) for r in rows)
        files["assets/qideng/textures/"+file]=png(rows)
        providers.append(dict(type="bitmap",file="qideng:"+file,ascent=7-top,
                              height=len(rows),chars=[chr(code)]))
    # All assets <=256 pixels, no shader or default font overrides.
    board=frame()
    glyph("west",[r[:600] for r in board],0xe100,0)
    glyph("east",[r[600:] for r in board],0xe101,0)
    for i,(key,(row,index)) in enumerate(models.RESIDENTS.items()):
        assert index==i
        # One precompiled 26.3-compatible tile per person. Never change the order silently.
        data = (HERE / "portraits" / (key + ".png")).read_bytes()
        assert data.startswith(b"\x89PNG\r\n\x1a\n") and struct.unpack(">II",data[16:24]) == (161,249)
        file = f"folio/{key}.png"
        files["assets/qideng/textures/"+file] = data
        providers.append(dict(type="bitmap", file="qideng:"+file, ascent=-3, height=142,
                              chars=[chr(0xe120+i)]))
    for i in range(len(ICONS)):
        # The second row is drawn from line 1 (nine pixels below the first).
        glyph("tab"+str(i),button(i),0xe150+i,112 if i in (0,1,2,6,7,8) else 121)
    providers.append(dict(type="space",advances={chr(0xe200+i):i-306 for i in range(613)}))
    files["assets/qideng/font/folio.json"]=json.dumps(dict(providers=providers),separators=(',',':')).encode()
    return files
