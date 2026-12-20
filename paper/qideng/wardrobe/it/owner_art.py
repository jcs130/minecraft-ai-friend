"""Exercise the offline importer and the actual wardrobe transport. No vendor art required."""
import argparse
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

HERE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(HERE))
import companion_import as art
from assemble import build,classpath
from models import outfit


def reject(fn):
    try:fn()
    except (ValueError,KeyError,TypeError,FileNotFoundError):return
    raise AssertionError("unexpected asset acceptance")


def run(tmp,cache,collection):
    if collection is None:
        parts=outfit('buddy1')
        geo=json.loads(parts['main.json'])
        skin,size=art.atlas(parts['cloth.png'])
        assert size==(128,64)
        reject(lambda:art.atlas(b"hello"))
        reject(lambda:art.atlas(skin[:16]+b'\0\0\x08\x01'+skin[20:]))
        for path in ('../a','c:/a','//network','\\bad','..','a/../b','a.','a//b','http://host/a','a:stream'):
            reject(lambda:art.relative(path))
        reject(lambda:art.parse(b'{"x":1,"x":2}'))
        for fail in ('cycle','range','duplicates','count','uv'):
            bad=copy.deepcopy(geo)
            bones=bad['minecraft:geometry'][0]['bones']
            box=next(b['cubes'][0] for b in bones if b.get('cubes'))
            if fail=='cycle':bones[0]['parent']=bones[-1]['name']
            elif fail=='range':box['size']=[6000,1,1]
            elif fail=='duplicates':bones.append(bones[0])
            elif fail=='count':bones[0]['cubes']=[box]*(art.CUBES+1)
            elif fail=='uv':box['uv']=['q.time',0]
            reject(lambda:art.mesh(bad,size,'test'))
        for label in ('ambiguous.zip','bad.zip'):
            path=tmp/label
            with zipfile.ZipFile(path,'w') as z:
                z.writestr('x','x')
                z.writestr('X' if label=='ambiguous.zip' else '../escape','x')
            def opened():
                with art.source(path):pass
            reject(opened)
        with zipfile.ZipFile(tmp/'test.zip','w') as z:
            z.writestr('model/main.json',parts['main.json'])
            z.writestr('model/art.png',parts['cloth.png'])
            z.writestr('model/extra.js','THIS_MUST_NOT_BE_PRESENT')
            z.writestr('note.txt','project fixture')
        rows=[dict(source='test.zip',name='灯影'+str(i),gender='通用',credit='栖灯 · 自制',
                   geometry='model/main.json',texture='model/art.png',notice='note.txt') for i in range(8)]
        files,notice=art.convert(rows[0],tmp,'model0')
        assert b'THIS_MUST_NOT_BE_PRESENT' not in b''.join(files.values()) and 'project fixture' in notice
        assert len(files)==5
        plan=tmp/'plan.json'
        plan.write_text(json.dumps(dict(models=rows)),'utf8')
        collection=tmp/'collection'
        art.compile_pack(plan,collection,cache)
        reject(lambda:art.compile_pack(plan,collection,cache))
        print('PASS malformed atlas, paths, ZIP, duplicate keys, geometry, scripts, credits, fresh outputs')
    jar=HERE/'build'/'qideng-wardrobe.jar'
    opts=classpath(tmp,jar,cache)
    subprocess.run([build.jdk('javac'),'-proc:none','--release','25','-encoding','UTF-8',
                    *opts,'-d',tmp,HERE/'it/CodecTest.java'],cwd=tmp,check=True)
    subprocess.run([build.jdk('java'),*opts,'city.qideng.wardrobe.CodecTest',tmp,collection],
                   cwd=tmp,check=True,timeout=45)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--cache',type=Path,required=True)
    p.add_argument('--collection',type=Path)
    args=p.parse_args()
    with tempfile.TemporaryDirectory() as root:
        run(Path(root),args.cache.resolve(),args.collection.resolve(strict=True) if args.collection else None)
