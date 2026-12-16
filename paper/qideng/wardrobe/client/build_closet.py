"""Compile the optional Fabric companion with an installed 26.3 JDK and offline client files."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
sys.path.insert(0,str(HERE.parent))
import assemble
from client_index import index

def checked(p,sha):
    if hashlib.sha1(p.read_bytes()).hexdigest()!=sha:
        raise ValueError("changed client library "+p.name)
    return p

def build(home,mods,out):
    ver=json.loads((home/'minecraft-version.json').read_text('utf-8-sig'))
    fab=json.loads((home/'fabric-profile.json').read_text('utf-8-sig'))
    spec=json.loads((ROOT/'portal/client/modrinth.index.json').read_text('utf8'))
    if ver['id']!='26.3' or not fab['id'].startswith("fabric-loader-0.20.1-"):
        raise ValueError("use Fabric 0.20.1 and MC 26.3")
    cp=[checked(home/'minecraft-26.3-client.jar','e877b6a07acd633fb3bb475002175cec036e7b87')]
    for lib in ver['libraries']:
        a=lib['downloads']['artifact']
        f=(home/'libraries'/a['path']).resolve()
        if f.is_relative_to(home/'libraries') and f.is_file() and 'natives-' not in f.name:
            cp.append(checked(f,a['sha1']))
    cp.append(home/'libraries/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar')
    mixin=home/'libraries/net/fabricmc/sponge-mixin/0.17.5+mixin.0.8.7/sponge-mixin-0.17.5+mixin.0.8.7.jar'
    if hashlib.sha256(mixin.read_bytes()).hexdigest()!='03f0065023bfc3045d71bfb99872451d9ad5a0800a5a0dac34ab8c7d5c134f5d':
        raise ValueError("mixin version")
    cp.append(mixin)
    cp.append(ysm:=mods/assemble.CLIENT)
    if hashlib.sha256(ysm.read_bytes()).hexdigest()!=assemble.SHA:
        raise ValueError("wrong ModernYSM build")
    with zipfile.ZipFile(ysm) as z:
        refs=index(z,client=True)
    api,=[f for f in spec['files'] if f['path'].startswith('mods/fabric-api-')]
    with tempfile.TemporaryDirectory() as tmp:
        temp=Path(tmp)
        with zipfile.ZipFile(checked(mods/Path(api['path']).name,api['hashes']['sha1'])) as z:
            for name in sorted(z.namelist()):
                if name.startswith("META-INF/jars/") and name.endswith(".jar"):
                    part=temp/Path(name).name
                    part.write_bytes(z.read(name))
                    cp.append(part)
        args=temp/'deps.txt'
        args.write_text('-cp\n"'+os.pathsep.join(p.as_posix() for p in cp)+'"\n','utf8')
        classes=temp/'classes'
        classes.mkdir()
        subprocess.run([assemble.build.jdk("javac"),'-proc:none','--release','25','-encoding','UTF-8',
                        '@'+str(args),'-d',classes,HERE/'Closet.java',HERE/'PreviewGuard.java'],check=True,cwd=temp)
        payload={f.relative_to(classes).as_posix():f.read_bytes() for f in classes.rglob('*.class')}
        payload['qideng-client.tsv']=refs
        payload['qideng-closet.mixins.json']=(HERE/'qideng-closet.mixins.json').read_text('utf8').encode()
        payload['fabric.mod.json']=(HERE/'fabric.mod.json').read_text('utf8').encode()
        with zipfile.ZipFile(out,'w') as z:
            for name,content in sorted(payload.items()):
                info=zipfile.ZipInfo(name)
                info.create_system=0
                z.writestr(info,content)
    print("PASS Fabric helper",out.name,len(payload),"entries",hashlib.sha256(out.read_bytes()).hexdigest())

if __name__=='__main__':
    cmd=argparse.ArgumentParser(description=__doc__)
    cmd.add_argument('--client-home',type=Path,required=True)
    cmd.add_argument('--mods',type=Path,required=True)
    cmd.add_argument('--out',type=Path,default=ROOT/'portal/public/qideng-closet-1.1.0.jar')
    a=cmd.parse_args()
    build(a.client_home.resolve(),a.mods.resolve(),a.out.resolve())
