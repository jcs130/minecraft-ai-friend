"""Private off-screen test client. Existing local lab files and synthetic localhost world only."""
from pathlib import Path
import os, json, tempfile, uuid, hashlib, zipfile, subprocess, shutil
here=Path(__file__).resolve().parent
jdk=Path(os.environ['JAVA_HOME'])/'bin'
def check(f,h):
    assert f.is_file() and hashlib.new('sha256' if len(h)==64 else 'sha1',f.read_bytes()).hexdigest()==h,f
    return f.resolve()
def prep(cl,cache,ysm=None,vulkan=False,controller=None):
    if os.name!='nt' or not __debug__:
        raise RuntimeError("Run the Windows lab with assertions enabled")
    cl=cl.resolve(strict=True)
    api=cl/'fabric-api-0.165.0+26.3.jar'
    fabric_sha256='18442e2ad466d6ef41c37dbb4cb68495e6ca6658b1f1ee9be76143d155ef2c88'
    looks=ysm is not None
    cache.mkdir(parents=True,exist_ok=True)
    tmp=Path(tempfile.mkdtemp(prefix='gpu-',dir=cache))
    print('GPU LAB',tmp.name,flush=True)
    mods=tmp/'mods';mods.mkdir()
    lib=cl/'libraries'
    ver=json.loads((cl/'minecraft-version.json').read_text('utf-8-sig'))
    fabric=json.loads((cl/'fabric-profile.json').read_text('utf-8-sig'))
    assert ver['id']==fabric['inheritsFrom']=='26.3'
    assert fabric['id'].startswith('fabric-loader-0.20.1-')
    assert fabric['mainClass']=='net.fabricmc.loader.impl.launch.knot.KnotClient'
    cp=[check(cl/'minecraft-26.3-client.jar','e877b6a07acd633fb3bb475002175cec036e7b87')]
    for item in ver['libraries']:
        a=item['downloads']['artifact']
        if 'natives-' in item['name'] and not item['name'].endswith('natives-windows'):continue
        f=(lib/a['path']).resolve()
        assert lib.resolve() in f.parents
        if f.exists():cp.append(check(f,a['sha1']))
    for item in fabric['libraries']:
        group,name,version=item['name'].split(':')
        f=lib/group.replace('.','/')/name/version/(name+'-'+version+'.jar')
        if not f.is_file() or lib.resolve() not in f.resolve().parents:raise ValueError(f.name)
        cp.append(f)
    check(cl/'assets/indexes/34.json','917ff6d74b9f635c46bac0d28857206bbcc1ffe4')
    shutil.copy2(check(api,fabric_sha256),mods)
    if looks:shutil.copy2(check(ysm,'a191b1a7a49172f26b589763e01a3c57256002d3b08e775d9804f303afa935ae'),mods)
    compilecp=list(cp)
    with zipfile.ZipFile(api) as z:
        for name in z.namelist():
            if name.startswith('META-INF/jars/') and name.endswith('.jar'):
                f=tmp/Path(name).name
                f.write_bytes(z.read(name));compilecp.append(f)
    if looks:compilecp.append(ysm)
    extra_sources=[]
    if controller:
        extra_sources=[here/'clientlab'/'optional'/'TestGamepad.java']
        with zipfile.ZipFile(controller) as z:
            f=tmp/'test-sdl-api.jar'
            f.write_bytes(z.read('META-INF/embeddedJars/sdl-api-fda4ece2775c-12.jar'))
            compilecp.append(f)
    def classpath(args,libs):
        f=tmp/args
        f.write_text('-cp\n"'+';'.join(j.as_posix() for j in libs)+'"\n','utf-8')
        return '@'+str(f)
    classes=tmp/'classes';classes.mkdir()
    subprocess.run([jdk/'javac.exe','-proc:none','-encoding','UTF-8',classpath('ccp',compilecp),'-d',classes,*sorted((here/'clientlab').glob('*.java')),*extra_sources],cwd=tmp,check=True)
    with zipfile.ZipFile(mods/'qdlab.jar','w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('fabric.mod.json',json.dumps(dict(schemaVersion=1,id='qd_lab',version='0.0.1',environment='client',entrypoints=dict(client=['city.qideng.lab.LabClient']),mixins=['qd_lab.mixins.json'])))
        z.writestr('qd_lab.mixins.json',json.dumps(dict(required=True,minVersion='0.8',package='city.qideng.lab.mixin',client=['Offscreen'],injectors=dict(defaultRequire=1))))
        for f in classes.rglob('*.class'):
            z.write(f,f.relative_to(classes).as_posix())
    (tmp/'hosts.lab').write_text('127.0.0.1 localhost\n::1 localhost\n','ascii')
    import socket, ipaddress
    # Synthetic player only. The resident pack URL is pinned to a specific Git object and SHA1.
    with (tmp/'hosts.lab').open("a",encoding="ascii") as allowed:
        host='raw.githubusercontent.com'
        for a in socket.gethostbyname_ex(host)[2]:
            addr=ipaddress.IPv4Address(a)
            assert addr.is_global
            allowed.write(str(addr)+' '+host+'\n')
    (tmp/'options.txt').write_text('fullscreen:false\npauseOnLostFocus:false\nskipMultiplayerWarning:true\nonboardAccessibility:false\nsoundCategory_master:0.0\nrenderDistance:4\nsimulationDistance:5\nmaxFps:30\nguiScale:2\nenableVsync:false\nlang:zh_cn\nnarrator:0\ntutorialStep:none\njoinedFirstServer:true\nshowAutosaveIndicator:false\n','utf8')
    if vulkan:
        with (tmp/'options.txt').open('a',encoding='ascii') as settings:
            # Pin the 26.3 settings schema so legacy options conversion cannot reset the choice.
            settings.write('version:5023\npreferredGraphicsBackend:"vulkan"\n')
    classpath('cp',cp)
    return tmp
def start(tmp,cl,port,name='QdCity'):
    cl=cl.resolve(strict=True)
    if name not in ("QdCity","QdOther"):raise ValueError("lab account only")
    uid=uuid.UUID(bytes=hashlib.md5(('OfflinePlayer:'+name).encode('ascii'),usedforsecurity=False).digest(),version=3)
    args=[str(jdk/'java.exe'),'-XX:ErrorFile='+str(tmp/'hs-error-%p.log'),'-Xms400m','-Xmx2600m','-XX:ActiveProcessorCount=4','-Duser.home='+str(tmp),'-Djava.io.tmpdir='+str(tmp),'-Djdk.net.hosts.file='+str(tmp/'hosts.lab'),'-Djava.net.preferIPv4Stack=true','-Djava.awt.headless=true','--enable-native-access=ALL-UNNAMED']
    if type(port)!=int or not 32767<port<65536:raise ValueError('local lab port')
    if (tmp/'mods'/'controlify-4.1.0+mc26.3-universal.jar').is_file():args.append('-Dlab.controller=true')
    args.append('-Dlab.port='+str(port))
    args.append('-Dlab.name='+name)
    args+=['@'+str(tmp/'cp'),'net.fabricmc.loader.impl.launch.knot.KnotClient','--username',name,'--uuid',uid.hex,'--version','26.3','--gameDir',str(tmp),'--assetsDir',str(cl/'assets'),'--assetIndex','34','--accessToken','0','--width','1100','--height','680']
    args+=['--quickPlayMultiplayer','127.0.0.1:'+str(port)]
    allowed={'PATH','SYSTEMROOT','WINDIR','OS','JAVA_HOME','PROCESSOR_ARCHITECTURE','SYSTEMDRIVE','NUMBER_OF_PROCESSORS','PROGRAMFILES','PROGRAMFILES(X86)','COMMONPROGRAMFILES','COMSPEC','PATHEXT','PROGRAMDATA'}
    env={k:v for k,v in os.environ.items() if k.upper() in allowed}
    env.update({'TEMP':str(tmp),'TMP':str(tmp),'USERPROFILE':str(tmp),'APPDATA':str(tmp),'LOCALAPPDATA':str(tmp),'ALSOFT_DRIVERS':'null'})
    with (tmp/'client-lab.log').open('w',encoding='utf-8') as log:
        return subprocess.Popen(args,env=env,cwd=tmp,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
def stop(p,tmp):
    if p.poll() is None:
        (tmp/'close.lab').touch()
        try:p.wait(55)  # let the render thread finish a cold resource-pack unload
        except subprocess.TimeoutExpired:
            p.terminate()
            p.wait(15)
    return p.returncode
