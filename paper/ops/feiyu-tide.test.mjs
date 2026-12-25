import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {stage} from './feiyu-tide.mjs';

function scratch(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'tide-stage-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}

test('refuses existing outputs, in-place edits, and other source revisions',t=>{
  const dir=scratch(t);
  const source=path.join(dir,'input'),dest=path.join(dir,'out');
  fs.mkdirSync(path.join(source,'animations'),{recursive:true});
  fs.writeFileSync(path.join(source,'animations/arm.animation.json'),'{}');
  assert.throws(()=>stage(source,dir),/fresh staging/);
  assert.throws(()=>stage(source,path.join(source,'child')),/inside/);
  assert.throws(()=>stage(source,dest),/Unexpected source/);
  assert(!fs.existsSync(dest));
});

const source=process.env.QD_TIDE_PUBLIC_FIXTURE;
test('preserves public textures, rig, authors, license and clips',{skip:!source},t=>{
  const dest=path.join(scratch(t),'stage');
  const {bones,cubes,hashes}=stage(source,dest);
  assert.equal(bones,32);
  assert.equal(cubes,320);
  assert.equal(hashes['models/main.json'],'dd697919ba674c277792bc17a44cc961a3ae835a54af94165284a73aecdad748');
  for(const file of Object.keys(hashes)) {
    const prev=fs.readFileSync(path.join(source,file));
    const next=fs.readFileSync(path.join(dest,'qd_dafeiyu',file));
    if(file==='ysm.json'){
      const a=JSON.parse(prev),b=JSON.parse(next);
      assert.deepEqual(a.metadata.authors,b.metadata.authors.slice(0,a.metadata.authors.length));
      assert.deepEqual(a.metadata.license,b.metadata.license);
      assert.deepEqual(a.files,b.files);
      assert.deepEqual(a.properties,b.properties);
    }else if(file!=='models/main.json')assert.deepEqual(prev,next);
  }
  assert.throws(()=>stage(source,dest),/fresh staging/);
});
