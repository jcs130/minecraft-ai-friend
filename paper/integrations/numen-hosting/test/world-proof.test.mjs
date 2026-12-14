import test from 'node:test';
import assert from 'node:assert/strict';
import {numenCorePort} from '../src/core-port.mjs';
import {NumenHostedBody} from '../src/numen-body.mjs';
import {PROTOCOL} from '../src/protocol.mjs';

const role={serverId:'local',roleUuid:'test-role',name:'QA',ownerId:'website-principal',
  numenOwnerUuid:'e05bc60a-7f25-4acd-969c-107f0d3a6488'};
const level='qiandengji:folkways_settlement';
const customUuid='7d5c020d-03ca-435c-bfe2-5391402412cd';
function rig(native=false){
  const state={protocol:PROTOCOL,bodyKind:'numen',serverId:role.serverId,roleUuid:role.roleUuid,
    name:role.name,mode:'harness',epoch:7,ready:true,fenced:true,sampledAt:1234567,
    position:[0,64,20],health:20,maxHealth:20,food:20,dimension:level,workPending:false};
  let body={facts:async()=>state};
  if(native){
    body=new NumenHostedBody({sessionFor:async()=>({
      listTools:async()=>({tools:[{name:'hosted_body'}]}),
      callTool:async({name,arguments:a})=>{
        assert.equal(name,'hosted_body');
        if(a.op==='capabilities')return {structuredContent:{protocol:PROTOCOL,stableIdentity:true,
          serverFence:true,inputTimeout:true,persistedReceipts:true,modes:['paused','numen','harness','manual'],
          sampledFacts:true}};
        assert.equal(a.op,'facts');
        assert.equal(a.expectedOwner,role.numenOwnerUuid);
        assert.equal(a.companion,role.roleUuid);
        return {structuredContent:state};
      }
    })});
  }
  const host={body,boot:'secret-boot',status:()=>({state:'ready',mode:'harness',epoch:7})};
  return {host,state,port:numenCorePort(host,role,7)};
}
test('authenticated hosted_body v1 is the only legacy source of a level key',async()=>{
  const {state,port}=rig(true);
  let first=await port.facts();
  assert.equal(first.worldKey,level);
  assert.equal(first.dimension,level);
  assert.equal(first.dimensionType,null);
  assert.equal(first.instanceId,null);
  assert.equal(first.worldUuid,null);
  assert.equal(first.ownerId,role.numenOwnerUuid);
  assert.equal(first.generation,port.identity.generation);
  assert.match(first.generation,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(first),/website-principal|secret-boot/);
  state.dimension='minecraft:aincrad';
  const next=await port.facts();
  assert.deepEqual(first.position,next.position);
  assert.notEqual(first.worldKey,next.worldKey);
  assert.equal(next.worldKey,'minecraft:aincrad');
  assert.equal(next.generation,first.generation);
  state.worldKey=null;
  assert.equal((await port.facts()).worldKey,null);
});
test('unproven dimension, explicitly typed dimension and null key never become a level',async()=>{
  const {port,state}=rig();
  state.dimension='minecraft:overworld';
  assert.equal((await port.facts()).worldKey,null);
  const raw=rig(true);
  raw.state.dimensionType='minecraft:overworld';
  assert.equal((await raw.port.facts()).worldKey,null);
  state.run='room-123';state.runId='stage-9';
  Object.assign(state,{worldKey:level,dimensionType:state.dimension,worldUuid:customUuid});
  const f=await port.facts();
  assert.equal(f.worldKey,level);assert.equal(f.dimensionType,'minecraft:overworld');
  assert.equal(f.worldUuid,customUuid);assert.equal(f.instanceId,null);
  state.instanceId='real-instance/1';
  assert.equal((await port.facts()).instanceId,'real-instance/1');
});
test('incomplete scope and mismatched role, server, mode or fence are unusable',async()=>{
  for(const patch of [{worldKey:'overworld'},{instanceId:'abc'},{worldKey:level,worldUuid:'bad'},{worldKey:level,instanceId:''}]){
    const {port,state}=rig();Object.assign(state,patch);
    await assert.rejects(port.facts(),{code:'WORLD_IDENTITY_INVALID'});
  }
  for(const patch of [{protocol:'foreign'},{bodyKind:'other'},{roleUuid:'other'},{serverId:'elsewhere'},
    {name:'another'},{mode:'manual'},{epoch:8},{ready:false},{fenced:false}]){
    const {port,state}=rig(true);Object.assign(state,patch);
    await assert.rejects(port.facts(),{code:'BODY_IDENTITY_MISMATCH'});
  }
});
test('same epoch after a new boot cannot borrow a previous port or a late sample',async()=>{
  const {host,port,state}=rig();
  host.body.facts=async()=>{host.boot='next-boot';return state;};
  await assert.rejects(port.facts(),{code:'CONTROL_CHANGED'});
  const next=numenCorePort(host,role,7);
  assert.notEqual(next.identity.generation,port.identity.generation);
  await assert.rejects(port.call({id:'old-action'}),{code:'CONTROL_CHANGED'});
  host.body.facts=async()=>null;
  assert.equal(await next.facts(),null);
});
