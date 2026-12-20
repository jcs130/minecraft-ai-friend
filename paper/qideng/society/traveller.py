"""The lantern clasp, fold-out carry case and fitting room. 26.3 bitmap font and local item models."""
import json
from pathlib import Path
from folio import Tile
from pack import png
from desk import blend,line,seal,mountains

HERE=Path(__file__).resolve().parent
ART=HERE/'companion'
EDGE,INK,PAPER,GOLD,BRONZE,TEAL='080f1b','11232e','fff0c5','efbf7a','91694a','83e3cc'
TONES=[
    ('312542','b57243','ffdd89'),('482337','b44d44','ffbf85'),
    ('14313e','227874','97e7bb'),('33213f','7b569e','efbee0'),
    ('202442','865148','ffbb84'),('112735','286364','9ddad5'),
]
THEMES=[
    ('192c39','334b5a','92b4c5'),('12393d','22645e','7de9cb'),
    ('473020','8b5432','ffcf82'),('352547','654976','deb9fa'),
    ('442737','853c51','ffb0a6'),('253357','435488','adcaff'),
]


def alpha(hexvalue,opacity):
    return bytes.fromhex(hexvalue)+bytes([opacity])


def graded(t,x,y,w,h,top,bottom,opacity=255):
    for j in range(h):t.rect(x,j+y,w,1,blend(top,bottom,j,h-1)[:3]+bytes([opacity]))


def case(t,x,y,w,h,edge,fill,cut=4):
    t.box(x,y,w,h,EDGE,cut)
    t.box(x+1,y+1,w-2,h-2,edge,cut)
    t.box(x+2,y+2,w-4,h-4,fill,max(1,cut-1))


def sky(t,x,y,w,h,night,light,mark):
    graded(t,x,y,w,h,night,light)
    for i in range(19):
        u=x+3+i*19%(w-5)
        v=y+3+i*31%(h-7)
        t.star(u,v,mark,1 if i%5==1 else 0)
    for j in range(-13,14):
        r=int((169-j*j)**.5)
        t.rect(x+w*3//4-r,y+h//3+j,2*r+1,1,mark)
    for v,c in [(0,'34364c'),(7,'1d3240'),(12,'151f32')]:
        points=[(x+u,y+h-18+(u*37+v*11)%9+v) for u in range(0,w,11)]
        points.append((x+w,y+h-10+v))
        mountains(t,points,y+h,c,None)


def passport(i,tryon=False):
    dark,mid,light=TONES[i]
    t=Tile(304,108 if tryon else 99)
    h=t.h
    x=123 if tryon else 96
    case(t,0,0,t.w,h,mid,alpha('0d1828',243),7)
    t.box(3,3,298,h-6,alpha(dark,244),5)
    t.box(x,4,300-x,h-8,alpha('101c2c',235),3)
    case(t,5,5,x-8,h-10,light,dark,5)
    sky(t,8,8,x-14,h-16,dark,mid,light)
    for j in range(2):
        sx=8 if j==0 else x-8
        for sy in (8,h-9):
            t.star(sx,sy,light,2)
    if tryon:
        # A pair of illuminated plinths, one per side of the same garment.
        for k in range(2):
            a=34+54*k
            for j in range(-3,4):
                width=21-2*abs(j)
                t.rect(a-width,93+j,width*2,1,'b38c63' if j==2 else '253b4b')
    else:
        t.rect(10,h-9,x-18,1,light)
    # Border, fine filigree, a hand-stitched edge along the clutch.
    graded(t,x+2,6,295-x,17,mid,dark)
    t.rect(x+3,23,294-x,1,light)
    for y in (40,76):
        t.rect(x+8,y,282-x,1,'304455')
        t.rect(x+8,y,14,1,mid)
    for x0,y0,r in [(278,9,1),(287,13,3),(292,17,1),(291,h-9,2),(280,h-9,1)]:t.star(x0,y0,light,r)
    t.rect(x+9,h-9,263-x,1,mid)
    t.rect(x+9,h-9,23,1,light)
    return t


def bag():
    t=Tile(304,222)
    case(t,0,0,304,222,'b38b59','10202e',7)
    # Side boards, one for the owner and one for changing clothes.
    for x in (1,241):
        case(t,x,0,62,222,'cc9963','172a37',5)
        graded(t,x+3,4,56,212,'18394a','101f2b')
        for y in (5,215):
            t.rect(x+9,y,45,1,'786044')
            for i in (7,54):t.star(x+i,y,GOLD,1)
    for y in (24,60,80,130,148,187):
        t.rect(248,y,48,1,'476773')
        t.star(272,y,TEAL,1)
    case(t,5,6,54,54,GOLD,INK,4)
    sky(t,8,9,48,48,'322844','8c5e57',GOLD)
    t.rect(9,93,46,1,'466677')
    t.rect(9,126,46,1,'466677')
    t.rect(9,146,46,1,'466677')
    t.rect(9,181,46,1,'466677')
    for y in (93,126,146,181):t.star(32,y,GOLD,1)
    case(t,63,0,178,222,GOLD,'0c1c2b',4)
    graded(t,67,3,170,13,'29545f','18323f')
    t.rect(68,16,168,1,'bd925b')
    t.star(228,9,TEAL,2);t.star(221,11,TEAL,1)
    t.rect(68,125,168,13,'e4c997')
    for i in range(9):
        for j in range(10):
            # Vanilla 6-row chest, title origin (+8,+6). No change to hitboxes.
            x=64+7+18*i
            y=(17+18*j) if j<6 else (138+18*(j-6) if j<9 else 196)
            hi='415965' if j<4 else ('b88857' if j==4 and i<6 else '60867a') if j<6 else '434a57'
            bg='213642' if j<4 else ('45343a' if j==4 and i<6 else '244346') if j<6 else '282f40'
            t.rect(x,y,18,18,'081522')
            t.rect(x+1,y+1,17,17,hi)
            t.rect(x+1,y+1,16,16,bg)
            t.rect(x+2,y+1,14,1,blend(hi,bg,2,3))
            t.star(x+15,y+15,hi,0)
    # These are pixels under real slots, never inventory stacks. Dim sockets show
    # through only where the companion has not equipped an actual piece of gear.
    for i,shape in enumerate(GEAR):
        stamp(t,72+i*18,90,icon(shape,('be976b','8b654d','352428'),16))
    for i,(label,symbol) in enumerate(CONTROLS):
        u,v=72+18*((i+42)%9),18+18*((i+42)//9)
        high,low=(GOLD,'c88d51') if 3<=i<7 else ('a3f1de','69bda8')
        for y,row in enumerate(symbol):
            for x in range(7):
                if row & (64>>x):t.rect(u+4+x,v+y,1,1,high if y<3 else low)
        for j,ch in enumerate(label):
            for y,row in enumerate(LETTERS[ch]):
                for x in range(7):
                    if row & (64>>x):t.rect(u+j*8+x,v+9+y,1,1,PAPER)
    return t


def stamp(dst,x,y,src):
    for v,row in enumerate(src.rows):
        for u in range(src.w):
            if row[4*u+3]:dst.rect(x+u,y+v,1,1,bytes(row[u*4:u*4+4]))


# Five to seven pixel pictograms over a 7x7 hand-lettered legend. Order matches Luggage.choose.
CONTROLS=(
    ('工作',[8,73,42,28,42,73,8]),('聊天',[62,65,93,65,62,16,32]),
    ('外形',[28,42,73,127,34,34,62]),('取放',[8,4,126,0,63,16,8]),
    ('穿戴',[54,73,99,34,34,34,62]),('副手',[8,42,42,43,123,62,28]),
    ('自动',[8,8,28,127,28,8,8]),('制作',[120,124,12,8,8,8,8]),
    ('仓库',[127,65,127,73,65,65,127]),('手记',[62,50,46,34,58,34,62]),
    ('返回',[8,16,62,65,62,16,8]),('关闭',[65,34,20,8,20,34,65]),
)
LETTERS={
    '工':[0,62,8,8,8,8,127], '作':[36,40,79,104,46,40,40],
    '聊':[119,85,85,85,85,114,36], '天':[62,8,8,127,8,20,99],
    '外':[36,36,54,86,20,36,68], '形':[121,42,44,121,42,42,76],
    '取':[127,85,85,86,86,117,17], '放':[36,116,47,53,85,85,90],
    '穿':[8,127,85,34,62,20,105], '戴':[34,123,34,127,58,117,43],
    '副':[119,85,117,5,117,85,115], '手':[14,56,8,62,8,127,24],
    '自':[8,62,34,62,34,34,62], '动':[106,2,127,37,37,85,105],
    '制':[41,121,41,121,125,109,42], '仓':[8,20,99,62,38,33,31],
    '库':[8,63,40,63,52,63,68], '记':[79,1,111,40,40,41,55],
    '返':[71,8,111,43,45,32,95], '回':[127,65,93,85,93,65,127],
    '关':[34,20,62,8,127,20,99], '闭':[95,65,127,73,89,105,73],
}


def badge(n):
    t=Tile(60,9)
    for i in range(7):
        v=GOLD if i<n else '47616c'
        x=3+i*8
        for j,row in enumerate(('01010','11111','11111','01110','00100')):
            for k,c in enumerate(row):
                if c=='1':t.rect(x+k,j+2,1,1,PAPER if j==1 and k==1 and i<n else v)
    return t


def button(i):
    dark,mid,light=THEMES[i]
    t=Tile(143,18)
    graded(t,0,0,143,18,mid,dark)
    t.rect(0,0,143,1,blend(light,mid,1,2))
    t.rect(0,17,143,1,'0c1927')
    t.rect(0,0,2,18,light)
    t.rect(21,4,1,10,blend(light,mid,2,3))
    for j in range(3):t.rect(136+j,5+j,1,7-2*j,light)
    t.rect(135,6,3,5,blend(mid,dark,1,2))
    return t

# Original small cut-pixel icons. Each row is a silhouette, with a lighter upper rim.
MARKS=[
    "001111100/011000110/010000010/111111111/100010001/101111101/100010001/100000001/111111111", # satchel
    "000010000/000111000/001111100/011010110/110010011/000010000/000010000/000010000/000111000", # forward
    "000000000/011101110/011101110/011101110/011101110/011101110/011101110/011101110/000000000",
    "000111000/010111010/111111111/011000110/111010111/011000110/111111111/010111010/000111000", # tasks
    "011111110/110000011/100000001/101010101/100000001/110000011/011111110/001100000/001000000",
    "001000000/101000111/111001110/011101100/001111000/000110000/111110000/000100000/011111110",
    "001101100/011111110/111111111/110101011/110000011/010111010/001111100/000111000/000010000",
    "001101100/011010110/110010011/101111101/001111100/001111100/001111100/011111110/011111110",
    "000111000/001101100/001101100/000111000/000000000/011111110/110000011/100000001/111111111",
    "111000111/101111101/100010001/101010101/101010101/100010001/111010111/001111100/000010000",
    "000111000/011111110/110000011/100111001/101101101/100111001/110000011/011111110/000111000",
    "001100000/011110000/111111000/011111100/001111110/000001111/000000111/000000011/000000001",
    "000010000/000111000/001111100/011111110/111111111/010000010/010010010/010010010/011111110",
    "000011000/000111000/001111000/011111000/110111000/011111000/001111000/000111000/000011000",
    "100000001/010000010/001000100/000101000/000010000/000101000/001000100/010000010/100000001",
    "000000000/000000001/000000011/100000110/110001100/011011000/001110000/000100000/000000000",
    "000011100/000011110/000010011/000010000/000010000/011110000/111110000/111100000/011000000",
    "000000000/011101110/111111111/111111111/011111110/001111100/000111000/000010000/000000000",
    "011111110/111111111/100000001/100111001/111101111/100111001/100000001/100000001/111111111",
    "000010000/000111000/010111010/001111100/111111111/001111100/010111010/000111000/000010000",
]
GEAR=[
    "001111100/011111110/111111111/111111111/110000011/110000011/110000011/100000001/000000000",
    "011000110/111101111/111111111/101111101/001111100/001111100/001111100/001111100/001111100",
    "011111110/011111110/011111110/011101110/011101110/011101110/011101110/011101110/011101110",
    "000000000/011101110/011101110/011101110/011101110/111101111/111101111/111101111/000000000",
    "000000000/000011100/001010101/001010101/101111101/111111111/011111110/001111100/000111000",
    "001111100/111111111/111111111/110010011/110111011/110010011/011111110/001111100/000010000",
]


def icon(shape,palette,size=13):
    t=Tile(size,size)
    rows=shape.split('/')
    for y,row in enumerate(rows):
        for x,c in enumerate(row):
            if c=='0':continue
            u=x+(size-9)//2
            v=y+(size-9)//2
            t.rect(u+1,v+1,1,1,palette[2])
            t.rect(u,v,1,1,palette[0] if y==0 or rows[y-1][x]=='0' else palette[1])
    return t


def resources():
    files={}
    fonts=[]
    def sprite(code,key,height,ascent,rows=None):
        dest='companion/'+key+'.png'
        if rows is None:raw=(ART/(key+'.png')).read_bytes()
        else:
            # An invisible metric marker prevents trimming transparent edge columns.
            rows[0][-1]=max(1,rows[0][-1])
            raw=png(rows)
        files['assets/qideng/textures/'+dest]=raw
        fonts.append(dict(type='bitmap',file='qideng:'+dest,ascent=ascent,height=height,chars=[chr(0xe000+code)]))
    def wide(code,key,tile,ascent):
        for side in (0,1):
            sprite(code+side,key+str(side),tile.h,ascent,[row[side*608:side*608+608] for row in tile.rows])
    for i in range(6):
        wide(i*2,'person'+str(i)+'_',passport(i),7)
        sprite(0x10+i,'job'+str(i),83,-1)
        sprite(0x18+i,'job'+str(i),49,4)
        sprite(0x40+i,'jobtitle'+str(i),12,-49)
        sprite(0x70+i,'button'+str(i),18,12,button(i).rows)
    # Precisely equal tiles. The client slices these atlases without a screen-space overlay.
    for key,first,rows in (('harbour',0,1),('atelier',3,2)):
        dest='companion/'+key+'.png'
        raw=(ART/(key+'-glyphs.png')).read_bytes()
        assert int.from_bytes(raw[16:20],'big')==3*192 and int.from_bytes(raw[20:24],'big')==rows*192
        assert int.from_bytes(raw[16:20],'big')*rows==int.from_bytes(raw[20:24],'big')*3
        files['assets/qideng/textures/'+dest]=raw
        for offset,height,ascent in ((0xc0,83,-1),(0xd0,49,4),(0xe0,16,11)):
            chars=[''.join(chr(0xe000+offset+first+i*3+j) for j in range(3)) for i in range(rows)]
            fonts.append(dict(type='bitmap',file='qideng:'+dest,ascent=ascent,height=height,chars=chars))
    wide(0x20,'shop',passport(5,True),7)
    story=Tile(304,62)
    case(story,0,0,304,62,'b99773',alpha('0d1828',244),4)
    story.rect(5,5,2,29,'f7be7a')
    story.rect(5,34,2,13,'83e3cc')
    story.rect(5,47,2,10,'b0c4d1')
    wide(0x22,'modelstory',story,7)
    for i,key in enumerate(['buddy'+str(j) for j in range(6)]+['jade','dusk','maple']):
        for j,side in enumerate(('front','back')):
            sprite(0x90+i*2+j,key+'_'+side,85,-3)
    wide(0x30,'bag',bag(),13)
    sprite(0x32,'left',222,13)
    sprite(0x33,'right',222,13)
    for i in range(5):sprite(0x50+i,'jobmode'+str(i),12,-64)
    for i in range(8):sprite(0x60+i,'heart'+str(i),9,-100,badge(i).rows)
    for i,shape in enumerate(MARKS):sprite(0x80+i if i<16 else 0xb0+i-16,
        'symbol'+str(i),13,10,icon(shape,(PAPER,GOLD,INK)).rows)
    for i,shape in enumerate(GEAR):
        key='gear'+str(i)
        files['assets/qideng/textures/item/'+key+'.png']=png(icon(shape,('e6ba83','ba8564','2a2128'),16).rows)
        files['assets/qideng/items/'+key+'.json']=json.dumps(dict(model=dict(type='minecraft:model',
            model='qideng:item/'+key)),separators=(',',':')).encode()
        files['assets/qideng/models/item/'+key+'.json']=json.dumps(dict(parent='minecraft:item/generated',
            textures=dict(layer0='qideng:item/'+key)),separators=(',',':')).encode()
    fonts.append(dict(type='space',advances={chr(0xe400+i):i for i in range(-352,353)}))
    files['assets/qideng/font/companion.json']=json.dumps(dict(providers=fonts),separators=(',',':')).encode()
    return files
