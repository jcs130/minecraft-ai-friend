"""Dialogue frames and authored scene art. No font replacement and no runtime download per line."""
import json
from pathlib import Path
import struct

from desk import Tile, W, H, MINT, BRASS, IVORY, border, seal, symbol
from pack import png

CAST=('r05','r01','r02','r09','mia','suli')
WITNESSES=('r06','r02','r01','r10','suli','mia')


def scene():
    t=Tile(W,H)
    border(t,['271b23','ba845a','332128','101b2c'])
    t.rect(4,4,304,112,'132535')
    t.rect(4,116,304,1,'e8b973')
    t.rect(4,117,304,1,'795144')
    for x in (116,151):
        t.rect(x,10,1,100,'614a3e')
        t.star(x,60,'ddb170',2)
    for y in (15,103):
        seal(t,134,y,'d6ad68','69463e',3)
    for i in range(57):
        t.rect(4,119+i,304,1,('132337','122236','122133','101e32')[i//15])
    t.box(11,121,74,16,'865339',3)
    t.box(12,122,72,14,'523332',3)
    t.rect(89,130,100,1,'62483d')
    t.star(90,130,BRASS,2)
    t.star(187,130,BRASS,2)
    for i in (10,301):
        t.star(i,168,BRASS,2)
    return t.rows


def lesson():
    t=Tile(W,H)
    border(t,['251f23','997348','102632','0c1928'])
    t.box(9,9,294,31,'142f3d',4)
    t.rect(17,39,276,1,'376064')
    for x in (19,293): t.star(x,24,BRASS,3)
    t.rect(24,57,1,53,'376065')
    for k in range(4):
        y=57+k*18
        seal(t,24,y,MINT,'1a454b',3)
        t.rect(33,y+6,249,1,'18323c')
        if not k: t.star(283,y,BRASS,2)
    t.rect(12,121,288,1,'965e44')
    t.rect(12,122,288,1,'3d3032')
    return t.rows


def resources():
    files,providers={},[]
    def put(name,data,code,height,top):
        art='chapters/'+name+'.png'
        files['assets/qideng/textures/'+art]=data
        providers.append(dict(type='bitmap',file='qideng:'+art,ascent=7-top,height=height,chars=[chr(code)]))
    for i,rows in enumerate([scene(),lesson()]):
        put('back%dw'%i,png([row[:624] for row in rows]),0xe500+2*i,180,0)
        put('back%de'%i,png([row[624:] for row in rows]),0xe501+2*i,180,0)
    for index,key in enumerate(CAST):
        for frame in range(8):
            name=key+'_'+str(frame)
            data=Path(__file__).with_name('chapters').joinpath(name+'.png').read_bytes()
            assert data[:8]==b'\x89PNG\r\n\x1a\n' and struct.unpack('>II',data[16:24])==((162 if frame<4 else 228),168)
            put(name,data,0xe510+index*8+frame,112,4)
    for index,key in enumerate(WITNESSES):
        for frame in range(4):
            name='clue_'+key+'_'+str(frame)
            data=Path(__file__).with_name('chapters').joinpath(name+'.png').read_bytes()
            assert data[:8]==b'\x89PNG\r\n\x1a\n' and struct.unpack('>II',data[16:24])==(228,168)
            put(name,data,0xe550+index*4+frame,112,4)
    files['assets/qideng/font/story.json']=json.dumps(dict(providers=providers),separators=(',',':')).encode()
    return files
