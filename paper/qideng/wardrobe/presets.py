"""Pin reviewed companion profiles to the exact artifact hashes in a local collection."""
import argparse
import hashlib
from pathlib import Path
import re

def bind(catalog:Path,output:Path,*,cards:Path=Path(__file__).with_suffix('.tsv')):
    data=[line.split('\t') for line in cards.read_text('utf8').splitlines()[1:]]
    roles={r[0]:r for r in data}
    if (not 1<=len(data)==len(roles)<=8 or not all(len(r)==13 and r[0]
            and re.fullmatch('[0-9a-f]{64}',r[-1]) for r in data)
            or len({r[-1] for r in data})!=len(data)):
        raise ValueError("each 13-column profile needs a unique title and a unique reviewed model SHA-256")
    seen=set()
    lines=[]
    reviewed={r[-1]:r[0] for r in data}
    for raw in (catalog/'manifest.tsv').read_text('utf8').splitlines():
        row=raw.split('\t')
        key,title,gender=row[:3]
        if len(row) not in (4,6) or not re.fullmatch('[0-9a-f]{64}',key) or key in seen:
            raise ValueError('invalid or duplicate asset')
        origin=catalog/(key+('.ysm' if len(row)==6 else '.bin'))
        if hashlib.sha256(origin.read_bytes()).hexdigest()!=key:
            raise ValueError('model content changed')
        seen.add(key)
        if title not in roles and key not in reviewed:continue
        if reviewed.get(key)!=title:
            raise ValueError('different model or name from reviewed profile: '+title)
        _,*entry,digest=roles[title]
        if (gender not in ('通用','男' if int(entry[3])>=4 else '女') or not 0<=int(entry[6])<8):
            raise ValueError('check voice and thumbnail for '+title)
        lines.append('\t'.join([key,*entry])+'\n')
    if not 0<len(lines)<=8:raise ValueError('expected 1..8 exact matches')
    with output.open('x',encoding='utf8',newline='\n') as stream:
        stream.writelines(lines)
    print('linked profiles',len(lines),'sha256',hashlib.sha256(output.read_bytes()).hexdigest())

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--collection',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--cards',type=Path,default=Path(__file__).with_suffix('.tsv'))
    args=p.parse_args()
    bind(args.collection,args.output,cards=args.cards)
