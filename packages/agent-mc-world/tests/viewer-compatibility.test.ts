import {expect,it} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {get, type IncomingHttpHeaders} from 'node:http';
import {runInNewContext} from 'node:vm';
import {brotliDecompressSync, gunzipSync} from 'node:zlib';
import {startModernViewer} from '../core/modern-viewer.ts';
import {viewerBot,freeViewerPort} from './fixtures/viewer-bot.ts';

function requestScript(url: string, encoding?: string): Promise<{
  status: number | undefined;
  headers: IncomingHttpHeaders;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const headers = encoding === undefined ? {} : { 'accept-encoding': encoding };
    get(url, { headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

it('starts a 1.21.4 viewer without a prebuilt pack, bootstraps the actual registry and never controls or reconnects its body',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mc-viewer-compat-'));
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
  const version='1.21.1',client='/* fixture browser */',worker='/* fixture worker */',jar='a'.repeat(64);
  let handle:Awaited<ReturnType<typeof startModernViewer>>|undefined;
  try{
    for(const file of ['dist/modern-viewer.js','public/mesher.js','public/mesherWasm.js','public/threeWorker.js',
      `public/blocksStates/${version}.json`,`public/textures/${version}.png`,'render-assets/blockStatesModels.json',
      'render-assets/blocksAtlases.json','render-assets/itemsAtlases.json']){
      await mkdir(dirname(join(root,file)),{recursive:true});
      await writeFile(join(root,file),file==='dist/modern-viewer.js'?client:file==='public/mesher.js'?worker:'{}');
    }
    await writeFile(join(root,'viewer-assets.json'),JSON.stringify({minecraftVersion:version}));
    await writeFile(join(root,'public/asset-source.json'),JSON.stringify({minecraftVersion:version,clientJarSha256:jar}));
    await writeFile(join(root,'viewer-client.json'),JSON.stringify({minecraftVersion:version,clientJarSha256:jar,
      browserBundleSha256:hash(client),mesherSha256:hash(worker),runtimeRegistryVersion:1,preset:null}));
    const old=join(root,'old-config');await mkdir(old);
    await writeFile(join(old,'viewer-assets.json'),JSON.stringify({minecraftVersion:version}));
    await writeFile(join(old,'viewer-client.json'),JSON.stringify({minecraftVersion:version}));
    const {bot}=viewerBot('1.21.4');
    let joinMetadata: null | { address: string; port: number; title?: string; internal?: string }
      = { address: 'play.example.org', port: 25600, title: 'Fixture', internal: 'viewer-private-fixture' };
    handle=await startModernViewer(bot as never,{assetsDir:old,fallbackAssetsDir:root,port:await freeViewerPort(),
      remoteTextures:false,serverJoin:()=>joinMetadata});
    expect(handle.resources).toEqual({mode:'compatible',requestedVersion:'1.21.4',assetVersion:'1.21.1'});
    const response=await fetch(handle.url+'/');expect(response.status).toBe(200);
    const html=await response.text();expect(html.indexOf('/viewer-runtime.js')).toBeLessThan(html.indexOf('/index.js'));
    for (const pathname of ['/', '/third/', '/3dview/']) {
      const page = await (await fetch(handle.url + pathname)).text();
      expect(page).toContain('<link rel="stylesheet" href="/viewer-server-join.css">');
      expect(page).toContain('<script src="/viewer-server-join.js" defer></script>');
    }
    for (const pathname of ['/?clean=1', '/third/?photo=1', '/photo/']) {
      expect(await (await fetch(handle.url + pathname)).text()).not.toContain('viewer-server-join');
    }
    const [badgeJs, badgeCss] = await Promise.all(
      ['/viewer-server-join.js', '/viewer-server-join.css'].map(pathname => fetch(handle!.url + pathname)));
    expect(badgeJs.status).toBe(200);
    expect(badgeCss.headers.get('content-type')).toMatch(/^text\/css/);
    expect(await badgeJs.text()).toContain("new URL('healthz', document.currentScript?.src");
    expect(await badgeCss.text()).toContain('body[data-viewer-clean=true] #viewer-server-join');
    for (const script of ['/index.js', '/viewer-runtime.js']) {
      const url = handle.url + script;
      const [identity, brotli, duplicate, gzip] = await Promise.all([
        requestScript(url),
        requestScript(url, 'gzip, br'),
        requestScript(url, 'br'),
        requestScript(url, 'br;q=0.2, gzip;q=0.8'),
      ]);
      for (const variant of [identity, brotli, duplicate, gzip]) {
        expect(variant.status).toBe(200);
        expect(variant.headers.vary).toBe('Accept-Encoding');
        expect(variant.headers['cache-control']).toBe('no-store');
        expect(Number(variant.headers['content-length'])).toBe(variant.body.length);
      }
      expect(identity.headers['content-encoding']).toBeUndefined();
      expect(brotli.headers['content-encoding']).toBe('br');
      expect(duplicate.body).toEqual(brotli.body);
      expect(gzip.headers['content-encoding']).toBe('gzip');
      expect(brotliDecompressSync(brotli.body).equals(identity.body)).toBe(true);
      expect(gunzipSync(gzip.body).equals(identity.body)).toBe(true);
      if (script === '/index.js') {
        expect(hash(identity.body.toString())).toBe(hash(client));
        expect((await requestScript(handle.url + '/third/index.js', 'br;q=0, *;q=0.5')).headers['content-encoding']).toBe('gzip');
        expect((await requestScript(url, 'br;q=0.5, identity;q=1')).headers['content-encoding']).toBeUndefined();
        expect((await requestScript(url, '')).body).toEqual(identity.body);
        const rejected = await requestScript(url, 'br;q=0, gzip;q=0, *;q=0');
        expect(rejected.status).toBe(406);
        expect(rejected.body.length).toBe(0);
      }
    }
    const scope:Record<string,any>={};
    runInNewContext(await (await fetch(handle.url+'/viewer-runtime.js')).text(),{globalThis:scope});
    expect(scope.__MC_VIEWER_REGISTRY__.data.version.minecraftVersion).toBe('1.21.4');
    expect(scope.__MC_VIEWER_RESOURCE_INFO__).toEqual(handle.resources);
    expect(JSON.stringify(scope)).not.toContain(root);
    expect(await (await fetch(handle.url+'/mesher.js')).text()).toBe('importScripts("/viewer-runtime.js");\n'+worker);
    expect((await fetch(handle.url+'/blocksStates/1.21.4.json')).status).toBe(200);
    const live=await fetch(handle.url+'/live/');
    expect(live.headers.get('content-security-policy')).toContain("frame-src 'self'");
    expect((await live.text()).match(/<iframe /g)).toHaveLength(1);
    const session=()=>fetch(handle!.url+'/live/session').then(r=>r.text());
    const id=await session();
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(await session()).toBe(id);
    const shell=await (await fetch(handle.url+'/live/shell.js')).text();
    {
      const loads:string[]=[];
      let current=id, next!:()=>Promise<void>, loaded!:()=>void, mount!:()=>void, saved='https://invalid.example/';
      const location={pathname:'/third/'};
      const status={textContent:''};
      const frame={
        contentWindow:{location},
        getAttribute:(key:string)=>key==='src' ? loads.at(-1) : null,
        set src(url:string){loads.push(url)},
        addEventListener(_:string,f:()=>void){loaded=f},
      };
      runInNewContext(shell,{
        document:{querySelector:(key:string)=>key==='iframe'?frame:status},location:{search:'?clean=1'},
        localStorage:{getItem:()=>saved,setItem:(_:string,v:string)=>{saved=v}},
        fetch:async()=>({ok:!!current,text:async()=>current}),AbortSignal,
        setTimeout:(fn:()=>Promise<void>,ms:number)=>{
          if(ms===120) mount=fn;
          else next=fn;
        },
      });
      await new Promise(resolve=>setImmediate(resolve));
      expect(loads).toEqual(['/third/?clean=1']);
      location.pathname='/';loaded();expect(saved).toBe('/');
      await next();current='';await next();await next();
      expect(status.textContent).toContain('重连');
      current=id;await next();expect(loads).toHaveLength(1);
      current='new';await next();
      expect(loads).toEqual(['/third/?clean=1','about:blank']);
      mount();
      expect(loads).toEqual(['/third/?clean=1','about:blank','/?clean=1']);
    }
    const health=await fetch(handle.url+'/healthz');
    expect(health.headers.get('cache-control')).toBe('no-store');
    const status=await health.json();
    expect(status).toMatchObject({ok:true,version:'1.21.4',resources:handle.resources});
    expect(status.serverJoin).toEqual({address:'play.example.org',port:25600,title:'Fixture'});
    joinMetadata={address:'192.168.0.7',port:25565};
    expect((await(await fetch(handle.url+'/healthz')).json()).serverJoin).toBeNull();
    joinMetadata=null;
    expect((await(await fetch(handle.url+'/healthz')).json()).serverJoin).toBeNull();
    // Optional painting records, fonts, item icons and audio are deliberately absent.
    expect((await fetch(handle.url+'/fonts/not-provided.json')).status).toBe(404);
  }finally{
    await handle?.close();
    expect(dirname(root)).toBe(resolve(tmpdir()));expect(root.split(/[\\/]/).at(-1)).toMatch(/^mc-viewer-compat-/);
    await rm(root,{recursive:true,force:true});
  }
});

it('serves exact-mode mesher.js with no-store, runtime bootstrap and session-busted worker URL to prevent cross-version cache poisoning', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mc-viewer-exact-cache-'));
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const version = '1.21.1', client = 'const workerUrl="mesher.js";', worker = '/* exact worker */', jar = 'b'.repeat(64);
  let handle: Awaited<ReturnType<typeof startModernViewer>> | undefined;
  try {
    for (const file of ['dist/modern-viewer.js', 'public/mesher.js', 'public/mesherWasm.js', 'public/threeWorker.js',
      'public/atlas-animations.json', `public/blocksStates/${version}.json`, `public/textures/${version}.png`,
      'render-assets/blockStatesModels.json', 'render-assets/blocksAtlases.json', 'render-assets/itemsAtlases.json']) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), file === 'dist/modern-viewer.js' ? client : file === 'public/mesher.js' ? worker : '{}');
    }
    await writeFile(join(root, 'viewer-assets.json'), JSON.stringify({ minecraftVersion: version }));
    await writeFile(join(root, 'public/asset-source.json'), JSON.stringify({ minecraftVersion: version, clientJarSha256: jar }));
    await writeFile(join(root, 'viewer-client.json'), JSON.stringify({
      minecraftVersion: version, clientJarSha256: jar,
      browserBundleSha256: hash(client), mesherSha256: hash(worker), runtimeRegistryVersion: 1, preset: null,
    }));
    const { bot } = viewerBot(version);
    handle = await startModernViewer(bot as never, { assetsDir: root, port: await freeViewerPort(), remoteTextures: false });
    expect(handle.resources).toEqual({ mode: 'exact', requestedVersion: version, assetVersion: version });
    const sessionId = await (await fetch(handle.url + '/live/session')).text();
    const indexJs = await (await fetch(handle.url + '/index.js')).text();
    expect(indexJs).toBe(`const workerUrl="mesher.js?s=${sessionId}";`);
    const mesherRes = await fetch(handle.url + `/mesher.js?s=${sessionId}`);
    expect(mesherRes.status).toBe(200);
    expect(mesherRes.headers.get('cache-control')).toBe('no-store');
    expect(await mesherRes.text()).toBe('importScripts("/viewer-runtime.js");\n' + worker);
    const atlasRes = await fetch(handle.url + '/atlas-animations.json');
    expect(atlasRes.headers.get('cache-control')).toBe('no-store');
  } finally {
    await handle?.close();
    await rm(root, { recursive: true, force: true });
  }
});
