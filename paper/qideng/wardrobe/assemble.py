"""Build using the pinned ModernYSM format reader. No client, native module or vendor model is installed."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
import build
from models import ROSTER,outfit
from client_index import index as client_index

CLIENT='openysm-fabric-26.3-5.jar'
URL='https://github.com/hongshaoluobotou/ModernYSM/releases/download/2.6.6.6-5/'+CLIENT
SHA='a191b1a7a49172f26b589763e01a3c57256002d3b08e775d9804f303afa935ae'


def classpath(tmp,binary,cache):
    cp=[tmp,binary]
    for jar in build.prepare(cache):
        with zipfile.ZipFile(jar) as z:
            for name in sorted(z.namelist()):
                dest=tmp/Path(name).name
                if (name.startswith("META-INF/libraries/") and
                    dest.name.startswith(('gson-', 'joml-', 'netty-buffer-', 'netty-common-'))
                    and dest.suffix=='.jar' and not dest.exists()):
                    dest.write_bytes(z.read(name))
                    cp.append(dest)
    return ['-cp',os.pathsep.join(str(f) for f in cp)]


def encode(tmp,client,cache):
    opts=classpath(tmp,client,cache)
    for key in ROSTER:
        d=tmp/key
        d.mkdir()
        for filename,data in outfit(key).items():
            (d/filename).write_bytes(data)
    subprocess.run([build.jdk('javac'), '-proc:none','--release','25','-encoding','UTF-8',
                    *opts,'-d',tmp,HERE/'tools/ModelCompiler.java'],cwd=tmp,check=True)
    hosts=tmp/'local'
    hosts.write_text('127.0.0.1 localhost\n::1 localhost\n','ascii')
    subprocess.run([build.jdk('java'),'-Djava.awt.headless=true','-Djdk.net.hosts.file='+str(hosts),
                    *opts,'ModelCompiler',tmp,*ROSTER],cwd=tmp,check=True,timeout=60)
    return {key:(tmp/(key+'.bin')).read_bytes() for key in ROSTER}


APACHE="cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
RUNTIME=('rip/ysm/zstd/', 'rip/ysm/algorithms/')
CODEC=('rip/ysm/security/YSMByteBuf.class','rip/ysm/security/YsmCrypt.class',
       'rip/ysm/security/YsmCrypt$CachePayload.class','rip/ysm/security/YsmCrypt$EncryptedPacket.class')


def assemble(cache):
    cache=cache.resolve()
    client=build.fetch(cache/CLIENT,URL,SHA)
    license_file=build.fetch(cache/'LICENSE-2.0.txt','https://www.apache.org/licenses/LICENSE-2.0.txt',APACHE)
    deps=[HERE.parent/k/'build'/('qideng-'+k+'.jar') for k in ('society','voice')]
    if not all(p.exists() for p in deps):
        raise RuntimeError('Build QidengVoice and QidengSociety first')
    jar=build.build('wardrobe',cache,[client,*deps])
    with tempfile.TemporaryDirectory(dir=jar.parent) as folder:
        tmp=Path(folder)
        payload={'outfits/'+name+'.bin':raw for name,raw in encode(tmp,client,cache).items()}
        payload['outfits/roster.txt']=('\n'.join(ROSTER)+'\n').encode('ascii')
        with zipfile.ZipFile(client) as z:
            payload["outfits/client.tsv"]=client_index(z)
            payload["META-INF/LICENSE-OpenYSM.txt"]=z.read("LICENSE")
            payload["META-INF/LICENSE-Apache-2.0.txt"]=license_file.read_bytes()
            for name in sorted(z.namelist()):
                if name.endswith('.class') and (name.startswith(RUNTIME) or name in CODEC):
                    payload[name]=z.read(name)
        with zipfile.ZipFile(jar) as z:
            payload.update((p,z.read(p)) for p in z.namelist())
        dest=tmp/jar.name
        with zipfile.ZipFile(dest,'w') as z:
            for name,data in sorted(payload.items()):
                info=zipfile.ZipInfo(name)
                info.create_system=0
                z.writestr(info,data)
        test=tmp/'checks'
        test.mkdir()
        opts=classpath(test,dest,cache)
        subprocess.run([build.jdk('javac'),'-proc:none','--release','25','-encoding','UTF-8',
                        *opts,'-d',test,HERE/'it/CodecTest.java'],cwd=test,check=True)
        subprocess.run([build.jdk('java'),*opts,'city.qideng.wardrobe.CodecTest',test],
                       cwd=test,check=True,timeout=45)
        dest.replace(jar)
    print('assembled',jar.name,hashlib.sha256(jar.read_bytes()).hexdigest(),flush=True)
    return jar


if __name__=='__main__':
    a=argparse.ArgumentParser()
    a.add_argument('--cache',type=Path,default=HERE.parent/'.lab')
    assemble(a.parse_args().cache)
