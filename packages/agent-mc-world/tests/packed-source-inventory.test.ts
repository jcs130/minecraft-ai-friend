import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect, it} from 'vitest';

it('verifies actual shipped source inputs and rejects missing or changed source bytes in packed mode',()=>{
  const root=mkdtempSync(join(tmpdir(),'mc-packed-source-'));
  const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
  const source='export const publicPort = true;\n';
  const runtime='export class MinecraftAgentClient {}\nexport const PROTOCOL="agent-mc/v1";\n';
  const types='export declare class MinecraftAgentClient {}\n';
  try{
    for(const directory of ['src','scripts','dist/runtime/src','dist/types'])mkdirSync(join(root,directory),{recursive:true});
    writeFileSync(join(root,'scripts/verify-build.mjs'),readFileSync(fileURLToPath(new URL('../scripts/verify-build.mjs',import.meta.url))));
    writeFileSync(join(root,'package.json'),JSON.stringify({type:'module',exports:{'.':{default:'./dist/runtime/src/index.js',types:'./dist/types/index.d.ts'}}}));
    writeFileSync(join(root,'release-sources.json'),JSON.stringify({viewer:{}}));
    writeFileSync(join(root,'src/public-port.ts'),source);
    writeFileSync(join(root,'dist/runtime/src/index.js'),runtime);
    writeFileSync(join(root,'dist/types/index.d.ts'),types);
    writeFileSync(join(root,'dist/build.json'),JSON.stringify({viewer:{included:false},
      files:[{file:'dist/runtime/src/index.js',sha256:hash(runtime)}],
      sourceFiles:[{file:'src/public-port.ts',sha256:hash(source)}]}));
    writeFileSync(join(root,'dist/types/manifest.json'),JSON.stringify({files:[{file:'index.d.ts',sha256:hash(types)}]}));
    const verify=()=>execFileSync(process.execPath,[join(root,'scripts/verify-build.mjs'),'--packed'],{encoding:'utf8',stdio:'pipe'});
    expect(verify()).toContain('Complete packed runtime');
    rmSync(join(root,'src/public-port.ts'));
    expect(verify).toThrow();
    writeFileSync(join(root,'src/public-port.ts'),'export const publicPort = false;\n');
    expect(verify).toThrow();
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('rejects missing viewer/web console assets when --require-viewer is passed and accepts complete viewer builds',()=>{
  const root=mkdtempSync(join(tmpdir(),'mc-packed-viewer-'));
  const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
  const source='export const publicPort = true;\n';
  const runtime='export class MinecraftAgentClient {}\nexport const PROTOCOL="agent-mc/v1";\n';
  const types='export declare class MinecraftAgentClient {}\n';
  const consoleFiles=['index.html','console.css','console.js','metrics.html','metrics.css','metrics.js'];
  try{
    for(const directory of ['src','scripts','dist/runtime/src','dist/types','dist/runtime/dist/client-console','dist/runtime/dist/viewer']){
      mkdirSync(join(root,directory),{recursive:true});
    }
    writeFileSync(join(root,'scripts/verify-build.mjs'),readFileSync(fileURLToPath(new URL('../scripts/verify-build.mjs',import.meta.url))));
    writeFileSync(join(root,'package.json'),JSON.stringify({type:'module',exports:{'.':{default:'./dist/runtime/src/index.js',types:'./dist/types/index.d.ts'}}}));
    writeFileSync(join(root,'release-sources.json'),JSON.stringify({viewer:{}}));
    writeFileSync(join(root,'src/public-port.ts'),source);
    writeFileSync(join(root,'dist/runtime/src/index.js'),runtime);
    writeFileSync(join(root,'dist/types/index.d.ts'),types);
    writeFileSync(join(root,'dist/types/manifest.json'),JSON.stringify({files:[{file:'index.d.ts',sha256:hash(types)}]}));
    writeFileSync(join(root,'dist/build.json'),JSON.stringify({viewer:{included:false},
      files:[{file:'dist/runtime/src/index.js',sha256:hash(runtime)}],
      sourceFiles:[{file:'src/public-port.ts',sha256:hash(source)}]}));

    const verifyViewer=()=>execFileSync(process.execPath,[join(root,'scripts/verify-build.mjs'),'--packed','--require-viewer'],{encoding:'utf8',stdio:'pipe'});
    expect(verifyViewer).toThrow(/Viewer assets are required/i);

    const files = new Map([['dist/runtime/src/index.js', hash(runtime)]]);
    const save = (name: string, content: string) => {
      const file = `dist/runtime/dist/${name}`;
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
      files.set(file, hash(content));
    };
    const saveManifest = () => writeFileSync(join(root, 'dist/build.json'), JSON.stringify({
      viewer: { included: true }, files: [...files].map(([file, sha256]) => ({ file, sha256 })),
      sourceFiles: [{ file: 'src/public-port.ts', sha256: hash(source) }],
    }));
    for (const name of consoleFiles) save(`client-console/${name}`, `/* ${name} */`);
    save('viewer/index.html', '<main>Viewer stub</main>');
    saveManifest();
    expect(verifyViewer).toThrow(/viewer-client\.json/);

    const minecraftVersion = '1.21.1';
    const clientJarSha256 = 'a'.repeat(64);
    const browser = 'export const viewer = true;';
    const mesher = 'export const mesher = true;';
    const origin = { minecraftVersion, clientJarSha256 };
    save('viewer/viewer-assets.json', JSON.stringify({ minecraftVersion }));
    save('viewer/public/asset-source.json', JSON.stringify(origin));
    save('viewer/dist/modern-viewer.js', browser);
    save('viewer/public/mesher.js', mesher);
    const client = { ...origin, browserBundleSha256: hash(browser), mesherSha256: hash(mesher) };
    save('viewer/viewer-client.json', JSON.stringify(client));
    for (const name of ['public/mesherWasm.js', 'public/threeWorker.js',
      'render-assets/blockStatesModels.json', 'render-assets/blocksAtlases.json', 'render-assets/itemsAtlases.json',
      `public/blocksStates/${minecraftVersion}.json`, `public/textures/${minecraftVersion}.png`]) {
      save(`viewer/${name}`, `fixture: ${name}`);
    }
    saveManifest();
    expect(verifyViewer()).toContain('Complete packed runtime');
    save('viewer/viewer-client.json', JSON.stringify({ ...client, browserBundleSha256: 'b'.repeat(64) }));
    saveManifest();
    expect(verifyViewer).toThrow(/browser or worker manifest/);
    save('viewer/viewer-client.json', JSON.stringify(client));
    save('client-console/metrics.js', '');
    saveManifest();
    expect(verifyViewer).toThrow(/release asset is empty.*metrics\.js/);
  }finally{rmSync(root,{recursive:true,force:true});}
});
