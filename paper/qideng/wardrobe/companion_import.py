"""Compile an operator's own static Bedrock/YSM art. No client uploads, URLs or scripts.
All paths inside source directories or ZIPs are relative, and only the named JSON,
PNG and optional credit text are consumed. The output stays outside release jars.
"""
import argparse
from contextlib import contextmanager
import hashlib
import io
import json
import math
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import zipfile

import assemble
from models import geometry, animations

MAX=6*1024*1024
BONES=384
CUBES=4096
KEY=re.compile(r"[a-zA-Z0-9_\u4e00-\u9fff.-]{1,64}")
LABEL=re.compile(r"[\w\u4e00-\u9fff· 　—+/.、，（）()\-]{1,80}")


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def obj(pairs):
    d={}
    for k,v in pairs:
        check(k not in d,"duplicate JSON key")
        d[k]=v
    return d


def parse(raw):
    check(len(raw)<=MAX,"large JSON")
    v=json.loads(raw.decode('utf-8-sig'),object_pairs_hook=obj)
    check(type(v) is dict,"JSON object required")
    return v


def relative(s):
    check(isinstance(s,str) and 1<=len(s)<=192 and '\\' not in s,"relative asset path")
    parts=s.split('/')
    check(len(parts)<=10 and all(KEY.fullmatch(p) and p not in ('.','..')
          and not p.endswith('.') for p in parts),"invalid asset path")
    return s


@contextmanager
def source(src):
    # No extraction, search for scripts or recursive enumeration.
    check(not str(src).startswith(('//',chr(92)*2)),"local sources only")
    src=src.resolve(strict=True)
    if src.is_dir():
        def read(name):
            path=(src/relative(name)).resolve(strict=True)
            check(path.is_relative_to(src) and path.is_file() and path.stat().st_size<=MAX,"invalid asset")
            with path.open('rb') as f:
                raw=f.read(MAX+1)
            check(len(raw)<=MAX,"large file")
            return raw
        yield read
    else:
        check(src.suffix.lower()=='.zip' and src.stat().st_size<=32*1024*1024,"expected directory or zip")
        with zipfile.ZipFile(src) as pack:
            entries={}
            check(len(pack.infolist())<=1024,"too many entries")
            for item in pack.infolist():
                n=relative(item.filename.rstrip('/'))
                check(n.casefold() not in entries and not stat.S_ISLNK(item.external_attr>>16)
                      and not item.flag_bits&1,"duplicate, encrypted or symbolic entry")
                entries[n.casefold()]=item
            def read(name):
                item=entries[relative(name).casefold()]
                check(not item.is_dir() and 0<item.file_size<=MAX
                      and item.compress_type in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED),"invalid ZIP entry")
                return pack.read(item)
            yield read


def num(v,span=128):
    check(type(v) in (int,float) and -span<=v<=span and math.isfinite(v),"invalid coordinate")
    return v


def vec(a,n,span=128):
    check(type(a) is list and len(a)==n,"invalid vector")
    return [num(v,span) for v in a]


def atlas(png):
    from PIL import Image
    check(png[:8]==b'\x89PNG\r\n\x1a\n' and png[12:16]==b'IHDR',"PNG required")
    w,h=(int.from_bytes(png[k:k+4],'big') for k in (16,20))
    check(8<=w<=2048 and 8<=h<=2048,"expected 8..2048 pixel PNG")
    with Image.open(io.BytesIO(png),formats=['PNG']) as image:
        check(image.size==(w,h) and image.n_frames==1,"static PNG required")
        image=image.convert('RGBA')
        check(image.getbbox() is not None,"fully transparent texture")
        # Do not distribute private file metadata.
        plain=Image.new('RGBA',image.size)
        plain.paste(image)
        dest=io.BytesIO()
        plain.save(dest,format='PNG',compress_level=9)
        return dest.getvalue(),(w,h)


def mesh(document,dimensions,key,scale=1):
    # Normalize the legacy single geometry.* spelling to the Bedrock 1.12 layout.
    candidates=document.get("minecraft:geometry")
    if candidates is None:
        candidates=[v for k,v in document.items() if k.startswith("geometry.")]
    check(type(candidates) is list and len(candidates)==1 and isinstance(candidates[0],dict),"one geometry required")
    root=candidates[0]
    desc=root.get('description',root)
    width=desc.get('texture_width',desc.get('texturewidth',dimensions[0]))
    height=desc.get('texture_height',desc.get('textureheight',dimensions[1]))
    check(type(width) is int and type(height) is int and width>=8 and height>=8 and
          any((width*s,height*s)==dimensions for s in (1,2,4,8,16,32)),"atlas dimensions disagree")
    check(.4<=num(scale)<=1.25,"scale out of range")
    def scaled(v):
        return [round(c*scale,5) for c in vec(v,3,80)]
    def pose(raw):
        part={}
        if 'pivot' in raw:part['pivot']=scaled(raw['pivot'])
        if 'rotation' in raw:part['rotation']=vec(raw['rotation'],3,360)
        if 'mirror' in raw:
            check(type(raw['mirror']) is bool,"mirror flag")
            part['mirror']=raw['mirror']
        if 'inflate' in raw:part['inflate']=num(raw['inflate'],2)*scale
        return part
    raw=root['bones']
    check(type(raw) is list and 0<len(raw)<=BONES,"too many bones")
    bones=[]
    by_name={}
    count=0
    for rec in raw:
        name=rec['name']
        check(KEY.fullmatch(name) and name not in by_name,"invalid bone or duplicate")
        bone=dict(name=name,**pose(rec))
        if 'parent' in rec:bone['parent']=rec['parent']
        by_name[name]=bone
        cubes=[]
        for box in rec.get('cubes',[]):
            count+=1
            check(count<=CUBES,"too many cubes")
            o=scaled(box['origin'])
            s=scaled(box['size'])
            check(min(s)>=0 and max(s)>0 and all(-24<=a and a+b<=24 for a,b in ((o[0],s[0]),(o[2],s[2])))
                  and -8<=o[1] and o[1]+s[1]<=42,"model outside companion bounds")
            uv=box['uv']
            if isinstance(uv,dict):
                check(uv and uv.keys()<=set('up down east west north south'.split()),"invalid face")
                uv={d:dict(uv=vec(face['uv'],2,2048),uv_size=vec(face['uv_size'],2,2048)) for d,face in uv.items()}
            else:
                check(scale==1,"per-face UVs required when scaling")
                uv=vec(uv,2,2048)
            cubes.append(dict(origin=o,size=s,uv=uv,**pose(box)))
        if cubes:bone['cubes']=cubes
        bones.append(bone)
    check(count>0,"empty geometry")
    for bone in bones:
        cursor=bone
        seen=set()
        while 'parent' in cursor:
            parent=cursor['parent']
            check(parent in by_name and parent not in seen and len(seen)<32,"invalid bone tree")
            seen.add(parent)
            cursor=by_name[parent]
    return {"format_version":"1.12.0","minecraft:geometry":[dict(description=dict(
        identifier="geometry."+key,texture_width=width,texture_height=height,
        visible_bounds_width=4,visible_bounds_height=4,visible_bounds_offset=[0,1,0]),bones=bones)]}

def motion(geo):
    rig={p['name'] for p in geo['minecraft:geometry'][0]['bones']}
    alias={n.lower():n for n in rig}
    take=animations("buddy1")
    for mode,cycle in take['animations'].items():
        length=cycle['animation_length']
        mid=str(length/2)
        end=str(length)
        tracks={}
        for name,data in cycle['bones'].items():
            if name=='Body' and 'UpBody' in rig:name='UpBody'
            if name.lower() in alias:tracks[alias[name.lower()]]=data
        def sway(bone,x,y,z):
            if bone in rig:
                tracks[bone]={'rotation':{'0':[x,y,z],mid:[-x,-y,-z],end:[x,y,z]}}
        for name,pitch,yaw,roll in (('Tress',3,3,2),('PlaitL',4,2,3),('PlaitR',5,-2,-3),
                                    ('Ribbon',6,4,3),('Satchel',3,0,2)):
            sway(name,pitch,yaw,roll)
        for j in range(6):sway('CormyTail'+str(j),1,3+j*.6,j%2)
        sway('CormyHeadLantern',4,0,4)
        sway('CormyBeltLantern',5,0,-6)
        sway('CormyEarLeft',2,0,3)
        sway('CormyEarRight',2,0,-3)
        if 'Rotor0' in rig:
            for j in range(4):
                rotor='Rotor'+str(j)
                if rotor in rig:
                    # Small intervals keep lerp on a consistent path. End at a full turn.
                    n=max(1,round(length*2))
                    sign=1 if j%2 else -1
                    tracks[rotor]={'rotation':{str(length*i/(n*4)):[0,sign*i*90,0] for i in range(n*4+1)}}
            tracks['Body']={'position':{'0':[0,-.6,0],mid:[0,.6,0],end:[0,-.6,0]}}
        if 'ClosedLeftEye' in rig and 'ClosedRightEye' in rig:
            for side in ('Left','Right'):
                eye='Closed'+side+'Eye'
                shut={'0':[0,0,0]}
                if mode=='idle':
                    shut.update({'2.00':[0,0,0],'2.04':[1,1,1],'2.16':[1,1,1],'2.20':[0,0,0]})
                tracks[eye]={'scale':shut}
        if not tracks:
            tracks[sorted(rig)[0]]={'position':{'0':[0,0,0],mid:[0,.15,0],end:[0,0,0]}}
        cycle['bones']=tracks
    return take


def label(entry):
    for field in ('name','credit','gender'):
        check(LABEL.fullmatch(entry[field]) and entry[field].strip()==entry[field],"invalid "+field)
    check(re.fullmatch(r"[\w\u4e00-\u9fff· -]{1,12}",entry['name']) and entry['gender'] in ('男','女','通用'),"short title and gender required")
def convert(entry,base,key):
    label(entry)
    with source(base/entry['source']) as read:
        raw,dimensions=atlas(read(entry['texture']))
        geo=mesh(parse(read(entry['geometry'])),dimensions,'personal',entry.get('scale',1))
        notes=read(entry['notice']).decode('utf-8-sig').strip() if entry.get('notice') else ''
        check(len(notes)<=8192 and not any(ord(ch)<32 and ch not in '\r\n\t' for ch in notes),"invalid notice")
    def data(value):
        return json.dumps(value,ensure_ascii=False,separators=(',',':')).encode()
    files={'main.json':data(geo),'arm.json':data(geometry('buddy1',True)),
           'info.json':data(dict(name='千灯纪 · '+entry['name'],authors=[entry['credit']],tips='同行伙伴专用')),
           'main.animation.json':data(motion(geo)), 'cloth.png':raw}
    return files,entry['name']+' · '+entry['credit']+'\n'+notes+'\n'


def original(entry,base,home,opts,hosts):
    """Only an owner's explicit list of unchanged, reviewed, local packs. No scanning or URLs."""
    label(entry)
    legacy=entry.get("normalize") in ("v15-cc0","v4-cc0")
    check(set(entry)-({"normalize"} if legacy else set())=={'name','gender','source','credit','sha256','variant','notice'},"unexpected pack options")
    check(re.fullmatch(r"[a-f0-9]{64}",entry['sha256']) and
          re.fullmatch(r"[a-zA-Z0-9_.-]{1,48}",entry['variant']),"expected a pinned file and texture")
    notes=entry['notice'].strip()
    check(0<len(notes)<=2048 and not any(ord(c)<32 for c in notes),"source notice required")
    check(not entry['source'].startswith(('//',chr(92)*2)),"local packs only")
    file=(base/entry['source']).resolve(strict=True)
    check(file.suffix.lower()=='.ysm' and file.is_file() and 2048<=file.stat().st_size<=2097152,"expected local .ysm pack")
    raw=file.read_bytes()
    check(hashlib.sha256(raw).hexdigest()==entry['sha256'],"unexpected pack hash")
    verified=home/(entry['sha256']+'.ysm')
    normalized=home/(entry['sha256']+'.qdc')
    with verified.open('xb') as f:f.write(raw)
    subprocess.run([assemble.build.jdk('java'),'-Xmx384m','-Djava.awt.headless=true',
                    '-Djdk.net.hosts.file='+str(hosts),*opts,'PackCheck',verified,entry['sha256'],entry['variant'],normalized,*([entry['normalize']] if legacy else [])],
                   cwd=home,check=True,timeout=45)
    entry['cache']=hashlib.sha256(normalized.read_bytes()).hexdigest()
    if legacy:notes+=' (CC0 '+entry['normalize'].split('-')[0]+' serialized for the standard v32 cache.)'
    return entry['name']+' · '+entry['credit']+'\n'+notes+'\n'


def compile_pack(plan,dest,cache):
    plan=plan.resolve(strict=True)
    cache=cache.resolve(strict=True)
    dest=dest.resolve()
    check(not dest.exists() and dest.parent.is_dir(),"use a fresh output folder")
    check(plan.stat().st_size<65536,"manifest too large")
    entries=parse(plan.read_bytes())['models']
    check(isinstance(entries,list) and 1<=len(entries)<=24 and
          len({row['name'] for row in entries})==len(entries),"1..24 unique model names required")
    client=cache/assemble.CLIENT
    check(client.is_file() and hashlib.sha256(client.read_bytes()).hexdigest()==assemble.SHA,
          "build wardrobe/assemble.py first to prepare the pinned reader")
    with tempfile.TemporaryDirectory(dir=dest.parent) as folder:
        tmp=Path(folder)
        output=tmp/'result'
        output.mkdir()
        keys=[]
        credits={}
        packed=[]
        for i,entry in enumerate(entries):
            key='model'+str(i)
            if 'variant' in entry:
                packed.append(entry)
                continue
            keys.append(key)
            home=tmp/key
            home.mkdir()
            files,credit=convert(entry,plan.parent,key)
            credits[entry["name"]]=credit
            for filename,raw in files.items():(home/filename).write_bytes(raw)
        opts=assemble.classpath(tmp,client,cache)
        subprocess.run([assemble.build.jdk('javac'), '-proc:none','--release','25','-encoding','UTF-8',
                        *opts,'-d',tmp,assemble.HERE/'tools/ModelCompiler.java',assemble.HERE/'tools/PackCheck.java'],cwd=tmp,check=True)
        hosts=tmp/'local'
        hosts.write_text('127.0.0.1 localhost\n::1 localhost\n','ascii')
        subprocess.run([assemble.build.jdk('java'),'-Xmx256m','-Djava.awt.headless=true',
                        '-Djdk.net.hosts.file='+str(hosts),*opts,'ModelCompiler',tmp,*keys],
                       cwd=tmp,check=True,timeout=60)
        for entry in packed:
            credits[entry["name"]]=original(entry,plan.parent,output,opts,hosts)
        rows=[]
        for i,entry in enumerate(entries):
            key="model"+str(i)
            if 'variant' in entry:
                rows.append('\t'.join([entry['sha256'],entry['name'],entry['gender'],entry['credit'],entry['variant'],entry['cache']])+'\n')
                continue
            data=(tmp/(key+'.bin')).read_bytes()
            sha=hashlib.sha256(data).hexdigest()
            with (output/(sha+'.bin')).open('xb') as f:f.write(data)
            rows.append('\t'.join([sha,entry['name'],entry['gender'],entry['credit']])+'\n')
            print(entry['name'],'x'+sha[:15],len(data))
        (output/'manifest.tsv').write_text(''.join(rows),'utf-8',newline='\n')
        (output/'NOTICE.txt').write_text('\n'.join(credits[e['name']] for e in entries),'utf-8',newline='\n')
        output.rename(dest)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for flag in ('--plan','--output','--cache'):parser.add_argument(flag,required=True,type=Path)
    args=parser.parse_args()
    compile_pack(args.plan,args.output,args.cache)
