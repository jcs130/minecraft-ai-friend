import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createBodyAdapterWorld, MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from 'agent-mc-world/client';
import { createFakeWorld, MineflayerBodyAdapter } from '../../src/index.ts';

function fixture() {
  const fake = createFakeWorld({ username:'Komi', completeAfterMs:20 });
  const at = Date.now();
  const origin = fake.world.requestFacts();
  origin.experience.observation.at = new Date(at).toISOString();
  const player = { name:'Alex', kind:'player', visible:true, playerVerified:true, id:22, position:[3,64,0] };
  const route = { generation:7, entities:[player] };
  const stability = { identity:['fake-realm','self'], sampledAtMs:at-2, position:[0,64,0], route };
  const facts = { ...origin, decisionStability:stability, performanceActivity:{ mode:'idle', observedAt:at },
    parts:[{key:'players',text:'TAB: Alex, NPC, Closer'}] };
  const env = { ...fake.world, requestFacts:() => facts, connectionReadiness:() => ({ ready:true, phase:'online' }) };
  const dir = mkdtempSync(join(tmpdir(),'peer-sdk-'));
  const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host:'offline.invalid', username:'Komi' };
  const body = new MineflayerBodyAdapter({ username:'Komi', serverId:'fake-realm' });
  const native = new MinecraftAgentClient({ cfg, dataDir:join(dir,'game'), log:nullLogger(),
    eventObservers:[body.observer] }, env as never);
  body.attach(native);
  const client = new MinecraftAgentClient({cfg, dataDir:join(dir,'control'), log:nullLogger(),
    companions:{allowedPeers:['Alex','NPC','Hidden','TAB','Ghost'],canSpeak:true,canWalk:true,range:6}},
    createBodyAdapterWorld(body));
  const close = async () => {
    await client.disconnect(); await native.disconnect();
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  };
  return {at, client, native, fake, body, facts, player, route, stability, close};
}

it('carries only visible native account evidence through both clients, never TAB, NPCs or rendered prose',async()=>{
  const f=fixture();
  try {
    f.route.entities.push({...f.player,name:'NPC',id:21,kind:'npc'}, {...f.player,name:'Hidden',id:20,visible:false},
      {...f.player,name:'Ghost',id:19,playerVerified:false}, {...f.player,name:'Komi',id:18});
    await f.client.connect();
    await f.client.refreshFacts(new AbortController().signal);
    const sample = f.client.currentFacts();
    expect(sample.socialPeers).toEqual({worldKey:'fake:overworld',sampledAtMs:f.at-2,
      players:[{account:'Alex',position:[3,64,0]}]});
    expect(sample.decisionStability?.route).toBeUndefined();
    const guidance=sample.parts.find(part=>part.key==='communication')?.text;
    expect(guidance).toContain('Alex');
    expect(guidance).not.toMatch(/NPC|TAB|Ghost|Hidden/);
    expect(f.fake.calls).toHaveLength(0);
  } finally { await f.close(); }
});

it('does not fuse snapshots with a stale, future, unverified or mismatched route',async()=>{
  const f=fixture();
  try {
    await f.client.connect();
    const absent=async()=>expect((await f.body.snapshot()).socialPeers).toBeUndefined();
    for(const invalid of [{playerVerified:undefined},{id:null},{position:[3,64]},{position:[3,NaN,0]},{visible:false}]) {
      Object.assign(f.player,invalid);
      await absent();
      Object.assign(f.player,{playerVerified:true,id:22,position:[3,64,0],visible:true});
    }
    f.route.entities.push({...f.player,id:32}); await absent(); f.route.entities.pop();
    f.stability.position[0]=1; await absent(); f.stability.position[0]=0;
    f.stability.identity[0]='other'; await absent(); f.stability.identity[0]='fake-realm';
    f.stability.sampledAtMs=f.at-3501; await absent();
    f.stability.sampledAtMs=f.at+10000; await absent();
    f.stability.sampledAtMs=f.at;
    f.facts.world.key=''; await absent();
    expect(f.fake.calls).toHaveLength(0);
  } finally { await f.close(); }
});

it.each(['generation','revision'] as const)('revokes visibility on changed %s and preserves original receipts', async field=>{
  const f=fixture();
  try {
    await f.client.connect();
    await f.client.refreshFacts(new AbortController().signal);
    const before=f.body.identity()!.generation;
    expect(f.client.currentFacts().socialPeers).toBeDefined();
    const requestId='once_social_01';
    const receipt=await f.body.act({verb:'move',requestId,args:{x:3,y:64,z:3}});
    expect(receipt.requestId).toBe(requestId);
    if(field==='revision') f.facts.world.revision++;
    else f.route.generation++;
    expect(f.body.identity()!.generation).not.toBe(before);
    expect(f.client.currentFacts().socialPeers).toBeUndefined();
    expect((await f.body.result(requestId)).requestId).toBe(requestId);
    expect(f.fake.calls).toHaveLength(1);
  } finally { await f.close(); }
});
