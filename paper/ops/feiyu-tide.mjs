// Produce a separate presentation candidate from the server's own public YSM model.
// Usage: node paper/ops/feiyu-tide.mjs <existing qd_dafeiyu directory> <new staging directory>
// This utility never installs assets or selects a rig on a live actor.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const pinned = {
  'animations/arm.animation.json': '5fd07dbd7e5abc419a0bcbc005887295ad043c27bf2e0b7317ca314992aa27b1',
  'animations/extra.animation.json': 'dcb7009dd7cf3199e5bcb0dd04dee517aaa199e59f2777ca90210a8d4937e0f5',
  'animations/main.animation.json': '38b10282305084c5b7f5a1dfafc4ced065f14dc072e5e65bd32ea9e88fff594e',
  'models/arm.json': '79b3a6d47a25fbd40ad7ebfc876828783816dd05fdf1aed0912f189aca8af351',
  'models/main.json': '9e35a471750fd4ae6c6ea0815aab8c87622c77489f73c6753ed88ab37e719e81',
  'textures/moon.png': 'f87ca771742bc04162405e9c9aed48b3665f0e648d2545f2e353d6085a17b9ee',
  'textures/pearl.png': '2d22dff7dc500a0db823517ac2a1e6e117c8bda8af4d867475606fc7849e51d4',
  'textures/sunset.png': 'bc17cb9a47dc6f94a01db1a9ccf1d844c350485b808f320d841db11c47a07080',
  'ysm.json': '8cfa854f1ece3d296bb0586928a3ec064e56c1ed6dbb0e3f346893c8e059e30d'
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function tailor(body) {
  const g=body['minecraft:geometry'][0], bones=g.bones;
  const bone=name=>{const b=bones.find(t=>t.name===name);assert(b,name);return b};
  const paint=(colour)=>({uv:[colour%8*16+3,Math.floor(colour/8)*16+3],uv_size:[10,10]});
  const [skin,blush,deep,ink,blue,foam,navy,slate,linen,shade,cobalt,gold,shadow,seaglass,coral,white]=Array.from({length:16},(_,i)=>i);
  const axes=['north','west','south','east','up','down'];
  const round=v=>+v.toFixed(3);
  const set=(name)=>bone(name).cubes=[];
  function box(name,x,y,z,w,h,d,c,rot=0,side=c,top=c,base=side,tilt=0,yaw=0){
   const item={origin:[x-w/2,y-h/2,z-d/2].map(round),size:[w,h,d],uv:Object.fromEntries(axes.map((k,i)=>[k,paint([c,side,side,side,top,base][i])]))};
   if(rot||tilt||yaw){item.pivot=[x,y,z].map(round);item.rotation=[tilt,yaw,rot];}
   bone(name).cubes.push(item);
   return item;
  }
  set('HairCap');set('HairBack');set('HairBackTip');set('Headdress');set('Ahoge');
  box('HairCap',0,33.64,.06,9.68,2.04,8.28,ink,0,deep,ink,deep);
  box('HairCap',0,32.42,3.36,9.7,4,1.97,deep,0,ink,ink);
  box('HairCap',0,34.64,.04,8.72,.52,7.5,ink);
  for(const s of [-1,1]){
   const side=s<0?'Right':'Left',hair=side+'Hair',tip=hair+'Tip',ear=side+'WhaleEar',r=side+'Ribbon';
   for(const key of [hair,tip,ear,r])set(key);
   box('HairCap',s*4.52,29.9,.24,1.08,7.91,6.97,deep,0,ink,ink,deep);
   box('HairCap',s*4.53,31.93,-3.82,1.25,3.64,1.33,ink,s*10,deep,ink,deep);
   box(hair,s*4.41,29.46,-3.89,1.2,5.88,.94,ink,-s*5,deep,ink,deep);
   box(hair,s*4.64,27.14,-3.81,.95,3.43,1.16,cobalt,-s*8,ink,ink,blue);
   box(hair,s*4.39,29.35,-4.385,.24,1.6,.11,blue,-s*4);
   box(hair,s*4.98,27.58,.84,1.14,6.48,4.51,ink,0,deep,ink,deep);
   // Strands run behind the shoulders; the sleeves and hands remain visible.
   box(tip,s*5.05,23.12,2.48,1.34,5.15,2.31,cobalt,s*9,ink);
   box(tip,s*5.47,20.68,2.83,.96,2.97,1.8,blue,s*21,cobalt);
   box(tip,s*5.9,19.65,3.25,.66,1.64,1.18,foam,s*31,blue);
   // A curved navy fin with a pale leading edge and pearl.
   box(ear,s*6.05,29.93,.25,2.47,1.26,2.57,deep,s*16,navy,ink,linen,0,-s*14);
   box(ear,s*7.61,30.53,.87,1.32,.89,1.96,deep,s*29,navy,blue,linen,0,-s*19);
   box(ear,s*8.34,31.07,1.39,.73,.53,1.01,blue,s*42,deep,foam,ink);
   box(ear,s*6.15,29.52,-.86,2.16,.32,.54,white,s*14,shade);
   box(ear,s*6.14,30.12,-1.02,.34,.34,.25,foam,45);
   box(r,s*5.37,28.73,-1.96,1.28,1.33,.86,navy,45,slate);
   box(r,s*5.38,28.72,-2.42,.91,.91,.35,gold,45);
   box(r,s*5.38,28.72,-2.63,.54,.54,.32,foam,45);
   box(r,s*5.34,27.57,-2.17,.19,1.34,.22,gold);
   box(r,s*5.34,26.92,-2.22,.49,.63,.46,white,45,shade);
   // Feathered bangs over the temple, opened at eye level.
   box('HairCap',s*3.12,32.85,-4.19,2.24,2.86,.94,ink,-s*12,deep,ink,deep);
   box('HairCap',s*3.52,31.86,-4.37,1.2,2.59,.61,cobalt,-s*16,ink,ink);
   box('HairCap',s*2.92,33.07,-4.693,1.08,.23,.16,blue,-s*9);
   box('HairCap',s*3.63,32.88,-4.73,.38,.18,.15,foam);
   box('HairCap',s*4.22,32.1,-4.68,.37,.37,.28,gold,45);
  }
  box('HairCap',-.58,33.22,-4.31,3.57,2.04,1.03,ink,-8,deep,ink);
  box('HairCap',1.48,33.2,-4.13,1.75,2.02,.86,cobalt,15,ink);
  box('HairCap',-.54,32.55,-4.67,1.82,2.56,.47,ink,-21,deep,ink);
  box('HairCap',.17,31.79,-4.77,.84,1.97,.34,cobalt,-29,ink);
  box('HairCap',-.96,33.25,-4.96,1.06,.23,.17,blue,-12);
  box('HairCap',-.24,33.06,-4.98,.28,.21,.15,foam);
  // Folded white headdress with navy velvet under-band.
  for(let j=-4;j<=4;j++){
   const x=j*1.05,y=35.18-.078*j*j;
   box('Headdress',x,y,-.63,1.21,1.2+(.19*(j%2===0)),2.11,j%2===0?white:linen,-j*7,shade,white);
   box('Headdress',x,y-.47,-1.77,1.15,.34,.37,navy,-j*7,deep);
  }
  for(const s of [-1,1]){
   box('Headdress',s*4.21,34.01,-1.82,1,1,.7,cobalt,45,ink);
   box('Headdress',s*4.21,34.01,-2.15,.59,.59,.3,white,45);
  }
  for(const [j,[x,y,w,h,r]] of [[.08,35.84,.44,1.84,-22],[.78,36.8,.43,1.17,-52],[1.58,37.12,.93,.4,0],[2.16,36.9,.39,.73,36],[2.13,36.32,.33,.66,-27]].entries())
   box('Ahoge',x,y,-1,w,h,.46,j===3?foam:j>1?blue:ink,r);
  box('HairBack',0,28.61,3.52,9.13,8.57,2.18,ink);
  for(let i=-3;i<=3;i++){
   const x=i*1.37,top=32.06-.14*Math.abs(i),h=9.7-.36*Math.abs(i);
   const z=4.68-.07*i*i;
   box('HairBack',x,top-h/2,z,1.51,h,.92,i%2?cobalt:ink,i*1.5,deep);
   box('HairBack',x+.22,29.83-.14*i*i,z+.49,.36,1.04,.14,blue,i*2);
   const l=[6.6,5.7,7.6,6.8,7.35,5.8,6.32][i+3];
   box('HairBackTip',x*1.05,23.45-l/2,z+.08,1.57,l,1.29,i%2?ink:cobalt,i*3,i%2?ink:cobalt,cobalt,blue);
   box('HairBackTip',x*1.12,23.5-l,z+.14,1.12,2.31,1.21,blue,i*4,blue,cobalt,foam);
   box('HairBackTip',x*1.18,22.13-l,z+.27,.7,1.34,.83,foam,i*5,foam);
  }

  // Retain the facial UVs.
  const face=bone('Head').cubes[0];face.origin[0]=-4.34;face.size[0]=8.68;face.size[1]=8.61;
  for(const side of ['Left','Right']){
   const s=side==='Right'?-1:1;
   const arm=side+'Arm',sleeve=side+'ForeArm';
   box(arm,s*4.85,22.86,-.08,3.56,2.42,3.68,slate,0,navy,slate,navy);
   box(arm,s*4.85,21.47,-.08,3.25,.34,3.67,shade);
   box(arm,s*4.85,21.84,-1.95,.54,.54,.18,gold,45);
   box(sleeve,s*4.9,17.42,-.1,2.52,2.75,2.85,navy,0,shadow,slate);
   box(sleeve,s*4.9,16.49,-.14,2.89,.38,3.05,cobalt);
   box(sleeve,s*4.9,15.62,-.16,2.87,1.03,3.11,white,0,shade);
   box(sleeve,s*4.9,15.94,-1.83,.52,.52,.22,gold,45);
   box(side+'Leg',s*1.89,.95,-.41,2.97,1.14,4.3,slate,0,navy);
   box(side+'Leg',s*1.89,.24,-.35,2.99,.5,4.45,shadow);
   box(side+'Leg',s*1.89,1.62,-2.26,2.44,.55,.53,navy);
   box(side+'Leg',s*1.89,1.66,-2.51,.57,.57,.23,gold,45);
  }
  for(const s of [-1,1]){
   box('Body',s*1.24,22.56,-3.46,1.69,1.14,.42,cobalt,s*17,deep,foam);
   box('Body',s*.89,21.23,-2.98,.6,2.38,.19,deep,s*27);
   box('Body',s*2.97,17.22,-2.41,.4,2.6,.3,slate);
  }
  box('Body',0,22.9,-3.94,1.02,1.02,.33,gold,45);
  box('Body',0,22.9,-4.18,.61,.61,.31,foam,45);
  box('Body',0,15.61,-2.74,6.22,1.15,.42,deep);
  box('Body',0,15.65,-3.03,.79,.79,.37,gold,45);
  box('Body',0,14.6,-2.53,7.69,1.17,.8,linen,0,shade);
  // Small pin-tucks and a scalloped lace hem.
  // Separate fabric layers at the shoulders and trim the overlapping apron panels.
  for(const sign of [-1,1]){
   const s=sign<0?'Right':'Left';
   bone(s+'Arm').cubes.splice(1,1);
   bone(s+'ForeArm').cubes[0].size[1]=3.12;
   bone(s+'ForeArm').cubes[0].origin[1]=15.9;
   bone(s+'Leg').cubes[1].size[1]=1.72;
  }
  set('Skirt');
  for(const [y,w,d,h] of [[6.47,13.9,9.44,2.04],[8.58,12.76,8.65,2.23],[10.8,11.19,7.57,2.29],[13.19,9.28,6.41,2.57]]){
   box('Skirt',0,y,0,w,h,d,y<9?navy:slate,0,navy,slate,shadow);
   const a=y>12?5.35:y>10?6.47:y>7?7.26:7.87;
   box('Skirt',0,y,-d*.5-.04,a,h+.12,.51,linen,0,shade,white,shade);
   for(const s of [-1,1]){
    box('Skirt',s*(a/2+.03),y,-d*.5-.23,.43,h+.13,.44,shade,0,shade,white);
    box('Skirt',s*(a/2+.13),y,-d*.5-.48,.21,h-.21,.15,white);
    box('Skirt',s*(w/2-1.19),y,-d*.5-.13,.61,h+.05,.27,slate,0,shadow,navy);
    box('Skirt',s*(w/2+.14),y,.2,.4,h-.11,1.41,slate,0,slate,navy);
   }
  }
  box('Skirt',0,5.99,0,14.1,.34,9.53,blue,0,cobalt);
  box('Skirt',0,5.45,0,14.32,.71,9.54,shade);
  for(let j=-6;j<=6;j++){
   const h=j%2===0?1.12:.88;
   for(const s of [-1,1])box('Skirt',j*1.08,5.65-h/2,s*4.7,1.04,h,.69,white,0,linen,white,shade);
   if (Math.abs(j)<4)box('Skirt',j*1.09,6.35,-5.03,1.03,.53,.37,white,0,shade);
  }
  for(const s of [-1,1]){
   box('Skirt',s*6.94,5.13,0,.56,.94,8.69,linen);
   box('Skirt',s*5.01,7.28,-4.95,.46,.46,.29,gold,45);
   box('Skirt',s*5.98,6.84,-4.81,.31,.31,.27,foam,45);
   box('Skirt',s*2.06,14.33,5.37,3.16,1.81,1.48,deep,-s*17,cobalt,blue);
   box('Skirt',s*1.8,12.8,5.33,1.1,3.46,.61,deep,s*28,cobalt);
  }
  box('Skirt',0,14.23,5.55,1.54,1.51,1.23,cobalt,45,blue,foam);
  box('Skirt',0,14.27,6.23,.71,.71,.27,white,45);
  // Whale embroidery on front pocket.
  box('Skirt',0,8.02,-5.15,3.92,2.71,.19,white,0,shade);
  box('Skirt',0,9.31,-5.26,3.92,.21,.11,shade);
  box('Skirt',-.35,7.92,-5.31,2.27,1.05,.13,cobalt);
  box('Skirt',-.41,7.5,-5.39,1.67,.28,.08,foam);
  box('Skirt',-.89,8.1,-5.4,.25,.25,.09,navy);
  box('Skirt',.95,8.25,-5.33,.63,.56,.13,cobalt,23);
  box('Skirt',1.25,8.57,-5.33,.65,.51,.13,cobalt,-27);
  box('Skirt',1.57,8.73,-5.34,.51,.24,.13,blue,24);
  box('Skirt',-.94,8.89,-5.31,.27,.26,.14,foam,45);
  // Asymmetrical sea-star pin and small silk bow at the temple.
  box('HairCap',-4.49,32.11,-4.94,1.17,1.12,.34,deep,45);
  for(const r of [0,90])box('HairCap',-4.49,32.11,-5.19,.38,1.63,.25,gold,r);
  box('HairCap',-4.49,32.11,-5.39,.76,.76,.28,white,45);
  box('HairCap',-4.49,32.11,-5.59,.4,.4,.17,foam,45);
  box('HairCap',-4.13,31.02,-4.88,.35,.35,.31,white,45);
  // A split fluke with bright marks along its leading edge.
  for(const side of ['Left','Right']){
   const s=side==='Right'?-1:1;
   box(side+'Fluke',s*3.5,11.34,14.48,2.84,.64,1.88,blue,s*11,ink,blue,foam,0,-s*27);
   box(side+'Fluke',s*4.6,11.96,15.74,2.2,.62,1.38,cobalt,s*21,ink,blue,foam,0,-s*36);
   box(side+'Fluke',s*5.66,12.5,16.93,1.49,.47,.78,foam,s*33,ink,foam,white,0,-s*39);
  }

}

export function stage(source, destination) {
  const input=fs.realpathSync(source);
  assert(!fs.existsSync(destination), 'Use a fresh staging directory');
  const base=path.join(fs.realpathSync(path.dirname(path.resolve(destination))),path.basename(path.resolve(destination)));
  const rel=path.relative(input,base);
  assert(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep),'Do not stage inside the live model');
  const files={};
  for (const [file,expected] of Object.entries(pinned)) {
    const p=path.join(input,file);
    const st=fs.lstatSync(p);
    assert(st.isFile() && st.size<=256*1024 && fs.realpathSync(p)===p,'Expected local public source '+file);
    const bytes=fs.readFileSync(p);
    assert.equal(sha(bytes),expected,'Unexpected source revision at '+file);
    files[file]=bytes;
  }
  const def=JSON.parse(files['ysm.json']);
  assert(def.spec===2 && def.properties.free===true);
  const body=JSON.parse(files['models/main.json']);
  const bones=body['minecraft:geometry'][0].bones;
  const rig=()=>bones.map(({name,parent,pivot,rotation})=>({name,parent,pivot,rotation}));
  const before=structuredClone(rig());
  tailor(body);
  assert.deepEqual(rig(),before);
  assert.equal(bones.length,32);
  const cubes=bones.flatMap(b=>b.cubes??[]);
  assert(cubes.length<=340);
  for(const c of cubes){
    assert(c.origin.every(Number.isFinite) && c.size.every(n=>Number.isFinite(n)&&n>0));
    for(const f of Object.values(c.uv))assert(f.uv.every((v,i)=>v>=0 && v+f.uv_size[i]<=128));
  }
  def.metadata.name='大肥鱼 · 潮汐珍珠 · 1.2.0';
  def.metadata.tips+=' 1.2.0 仅整理公开模型几何与服装层次。';
  def.metadata.authors.push({name:'jcs130 / Codex',role:'1.2.0 潮汐珍珠几何调整'});
  files['ysm.json']=Buffer.from(JSON.stringify(def));
  files['models/main.json']=Buffer.from(JSON.stringify(body));
  const output=path.join(base,'qd_dafeiyu');
  fs.mkdirSync(base);
  fs.mkdirSync(output);
  const hashes={};
  for (const [key,bytes] of Object.entries(files)) {
    const target=path.join(output,key);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,bytes,{flag:'wx'});
    hashes[key]=sha(fs.readFileSync(target));
    assert.equal(hashes[key],sha(bytes));
  }
  return {model:'qd_dafeiyu',bones:bones.length,cubes:cubes.length,hashes};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length,4,'Expected input model directory and a fresh staging directory');
  console.log(JSON.stringify(stage(process.argv[2],process.argv[3]),null,2));
}
