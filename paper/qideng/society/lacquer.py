"""Layered header art and nine-pixel reusable strips. Native dialog text stays selectable."""
import json
from folio import Tile
from pack import png
from desk import line,blend,mountains,pagoda,seal

W=304
# A moonlit photograph, a bound notebook, a river guide, a public expedition, and a shop ledger.
TONES=[
    ("291828","121626","7e405b","dc9fa2","ffd9b8"),
    ("2a211f","191c29","834331","d6a564","ffdc9b"),
    ("102430","0c1a29","166060","77c9bc","f1d090"),
    ("18192e","0f1c31","40427f","9b9acf","e7d8ad"),
    ("112a28","13222a","315848","94c790","ffda8b"),
]

def decorate(t,mode,accent,light):
    if mode==0:
        for y in range(-9,10):
            w=int((87-y*y)**.5)
            t.rect(268-w,13+y,2*w+1,1,"efa781")
        for x,y,u,v in [(297,4,275,17),(274,17,246,20),(276,16,267,10),
                         (265,18,254,12),(247,20,239,18),(290,10,281,21)]:
            line(t,x,y,u,v,"4a2846",2)
        for i,(x,y) in enumerate([(242,16),(248,20),(255,13),(258,10),(262,15),
                                  (270,10),(274,12),(279,18),(286,11),(291,7),(282,20),
                                  (250,11),(266,7),(292,15),(287,5),(238,12)]):
            for dx,dy in ((0,-1),(0,1),(-1,0),(1,0)):
                t.rect(x+dx,y+dy,1+i%2,1+i%2,["feefcb","ffb3b3","fc7e9a"][i%3])
            t.rect(x,y,1,1,"ef8550")
    elif mode==1:
        for i in range(30):
            t.rect(240+i,19-i//7,13,1,"683d34")
        for s in (-1,1):
            for i in range(17):
                y=9+(i<4)+(i<2)-(i>14)
                x=264+s*i
                t.rect(x,y,1,11,"f9dda2" if i>2 else "ce8552")
                t.rect(x,y+11,1,2,"884334")
            for y in (12,14,16):t.rect(252 if s<0 else 268,y,9,1,"b6825a")
        line(t,271,18,289,5,"fff1b3")
        for i in range(9):
            line(t,279+i,12-i,282+i,12-i,"faad58")
            line(t,278+i,11-i,278+i,9-i,"ffe3a8")
        t.rect(259,16,2,8,"d15e4e")
    elif mode==2:
        mountains(t,[(198,23),(221,13),(235,20),(248,11),(259,18),(285,10),(296,16)],
                  24,"265963","85c4b1")
        mountains(t,[(212,24),(239,17),(246,20),(262,13),(271,20),(286,16),(298,22)],
                  24,"143145","336165")
        pagoda(t,272,22,10,2,"162638","dc9362","ffcc65")
        for x,y in ((254,7),(228,9),(292,8)):t.star(x,y,"ffedba",1)
    elif mode==3:
        pts=[(226,18),(243,11),(261,16),(270,7),(284,19),(293,9)]
        for (x,y),(u,v) in zip(pts,pts[1:]):line(t,x,y,u,v,"9f93b3")
        for i,(x,y) in enumerate(pts):seal(t,x,y,light,"3c3562",3 if i in (2,3) else 2)
        for i in range(17):t.rect(219+(i*17)%74,4+(i*11)%18,1,1,accent)
    else:
        for i in range(8):
            x=233+7*i
            k="be6744" if i%2 else "eac083"
            t.rect(x,5,7,4,k)
            t.box(x,7,7,6,k,2)
        for x in (236,284):t.rect(x,13,2,10,"b7885b")
        for x,y,k in ((245,18,"ffb554"),(254,17,"fa7658"),(269,18,"a6d089"),(276,17,"fec07a")):
            t.star(x,y,k,3)
            t.rect(x-1,y-4,2,2,"86b670")
        t.rect(237,20,48,3,"72483a")
        t.rect(237,20,48,1,"daa468")

def pieces(mode):
    base,shade,high,accent,light=TONES[mode]
    def alpha(color,a):return bytes.fromhex(color)+bytes((a,))
    top=Tile(W,27)
    top.box(1,0,W-2,32,alpha("000000",180),6)
    top.box(2,1,W-4,32,alpha(accent,233),6)
    top.box(3,2,W-6,32,alpha(base,229),6)
    for y in range(3,26):
        left=max(5,9-y)
        top.rect(left,y,W-2*left,1,blend(high,base,y,26)[:3]+bytes([225]))
    top.rect(7,25,290,1,alpha(accent,125))
    top.star(13,13,accent,4)
    top.star(13,13,shade,2)
    top.star(13,13,light,1)
    decorate(top,mode,accent,light)
    def bar():
        t=Tile(W,9)
        t.rect(1,0,W-2,9,alpha("000000",180))
        t.rect(2,0,W-4,9,alpha(accent,233))
        t.rect(3,0,W-6,9,alpha(shade,212))
        t.rect(6,0,1,9,alpha(high,190))
        return t
    mid=bar()
    end=Tile(W,9)
    end.box(1,-6,W-2,15,alpha("000000",180),6)
    end.box(2,-6,W-4,14,alpha(accent,233),6)
    end.box(3,-6,W-6,13,alpha(shade,212),6)
    for i in (0,1):
        x=10 if not i else 273
        end.rect(x,5,21,1,accent)
        end.star(x+int(20*i),5,light,1)
    for x in (145,152,159):end.star(x,5,light if x==152 else accent,2 if x==152 else 1)
    # Draw one complete background before any words. A centred line must never move
    # the side rails, even when the client uses a different CJK font or Unicode widths.
    for n in range(1,25):
        rows=top.rows+mid.rows*n+end.rows
        assert len(rows)<=256
        rows[0][-1]=1
        for side in range(2):
            yield [r[608*side:608*(side+1)] for r in rows]


def resources():
    files={}
    rules=[]
    for i in range(len(TONES)):
        for j,rows in enumerate(pieces(i)):
            k=f"lacquer/{i}_{j}.png"
            files["assets/qideng/textures/"+k]=png(rows)
            rules.append(dict(type="bitmap",file="qideng:"+k,ascent=7,height=len(rows),chars=[chr(0xf100+48*i+j)]))
    rules.append(dict(type="space",advances={chr(0xee00+i):i-320 for i in range(641)}))
    files["assets/qideng/font/lacquer.json"]=json.dumps(dict(providers=rules),separators=(",",":")).encode()
    assert len(files)==241
    return files
