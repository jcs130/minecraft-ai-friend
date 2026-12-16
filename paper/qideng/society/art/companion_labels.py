"""One-time rasterization of fixed captions for the private satchel's decorative side boards.
Use Fusion Pixel 10px monospaced BDF zh-Hans 2026.11.10 (SIL OFL 1.1).
https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10
No font binary or replacement of the client's font is installed.
"""
import argparse
import hashlib
import re
import sys
import zipfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from folio import Tile
from pack import png
SHA='a6c58b0d23eb0e0dc011ab11c49974b9fccd069f22a89a49e889d205dbd4a2f3'
GOLD='ffdc99'
LIGHT='e0f3e8'
GREEN='86e0ca'
PALE='bacbda'


def render(pack):
    assert hashlib.sha256(pack.read_bytes()).hexdigest()==SHA
    with zipfile.ZipFile(pack) as archive:
        data=archive.read('fusion-pixel-10px-monospaced-zh_hans.bdf').decode('ascii',errors='replace')
    letters={}
    for block in data.split('STARTCHAR ')[1:]:
        ch=int(re.search(r'ENCODING (-?\d+)',block)[1])
        if ch<0:continue
        advance=int(re.search(r'DWIDTH (\d+)',block)[1])
        w,h,x,y=map(int,re.search(r'BBX (.+)',block)[1].split())
        rows=block.split('BITMAP',1)[1].split('ENDCHAR')[0].split()
        letters[chr(ch)]=advance,w,h,x,y,[bin(int(row,16))[2:].zfill(len(row)*4)[:w] for row in rows]
    def word(tile,top,s,color,mid=30):
        pen=mid-sum(letters[c][0] for c in s)//2
        for c in s:
            advance,w,h,x,y,rows=letters[c]
            for j,row in enumerate(rows):
                for i,bit in enumerate(row):
                    if bit=='1':tile.rect(pen+x+i,top+9-h-y+j,1,1,color)
            pen+=advance
    def save(name,tile):
        tile.rows[0][-1]=1
        (ROOT/'companion'/(name+'.png')).write_bytes(png(tile.rows))
    fixed=Tile(60,222)
    for y,label,color in ((99,'同行印记',GOLD),(132,'随行守则',GOLD),(150,'上方行囊',LIGHT),
                          (164,'下方自己',LIGHT),(186,'彼此独立',GREEN),(199,'无需拖动',GREEN)):
        word(fixed,y,label,color)
    save('left',fixed)
    instructions=Tile(60,222)
    for y,label,color in ((11,'交接物品',GOLD),(31,'左键一组',LIGHT),(45,'右键一个',LIGHT),
                          (66,'穿戴步骤',GOLD),(87,'先交给我',LIGHT),(101,'再点穿戴',LIGHT),
                          (115,'最后选物',LIGHT),(136,'装备归位',GOLD),(155,'点装备栏',LIGHT),
                          (169,'放回行囊',LIGHT),(195,'底栏换页',GREEN)):
        word(instructions,y,label,color)
    save('right',instructions)
    for i,name in enumerate(('巡灯向导','旅店学徒','见习药师','行脚记事员','修桥匠','林间斥候')):
        tile=Tile(60,12);word(tile,1,name,GOLD);save('jobtitle'+str(i),tile)
    for i,name in enumerate(('同行','原地等候','照料菜畦','搬运途中','制作中')):
        tile=Tile(60,12);word(tile,1,name,GREEN);save('jobmode'+str(i),tile)
    print('PASS captions on 13 transparent panels')


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--font',type=Path,required=True)
    render(p.parse_args().font)
