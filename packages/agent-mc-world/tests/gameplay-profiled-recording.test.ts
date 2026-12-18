import { it, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Server } from 'socket.io';
import { McapStreamReader } from '@mcap/core';
import * as zlib from 'node:zlib';
import { decodeGameplay } from '../src/learning/archive.ts';
import { startProfiledGameplayRecording, type ProfiledRecordingConfig } from '../src/learning/recording.ts';

const ids=['12345678-1234-1234-1234-123456789abc','12345678-1234-1234-1234-123456789abb'];
async function config(root:string,url:string):Promise<ProfiledRecordingConfig> {
  const profiles=await Promise.all((['1.21.1','1.21.11'] as const).map(async (expectedVersion,i)=>{
    const scopeKey=(i?'b':'a').repeat(64);
    const sourceDirectory=join(root,'journals',scopeKey);
    await mkdir(sourceDirectory,{recursive:true});
    await writeFile(join(sourceDirectory,'recent.json'),'[]');
    return {directory:join(root,'data'+i),statusFile:join(root,'state'+i+'.json'),scopeKey,sourceDirectory,
      recentIndexOnly:true,viewer:{url,sampleMs:100,expectedUsername:'Example',expectedUuid:ids[i]!,expectedVersion,
        expectedWorld:'sample:zone'+i,connectionRead:{url:url+'/healthz',expectedAddress:'sample.invalid:'+(25565+i)}}};
  }));
  return {profiles,statusFile:join(root,'selected.json')};
}
async function samples(directory:string) {
  const rows=[];
  for(const name of (await readdir(directory)).filter(x=>x.endsWith('.mcap'))){
    const reader=new McapStreamReader({validateCrcs:true,decompressHandlers:(zlib as any).zstdDecompressSync?{zstd:(zlib as any).zstdDecompressSync}:{}});
    reader.append(await readFile(join(directory,name)));
    let record;
    while((record=reader.nextRecord()))if(record.type==='Message')rows.push(decodeGameplay(record.data));
    expect(reader.done()).toBe(true);
  }
  return rows;
}
it('selects by both registry and join badge, only observes the correct body and world and seals independent archives',async()=>{
  const root=await mkdtemp(join(tmpdir(),'profiled-viewer-'));
  const requests:string[]=[],events:string[]=[];
  let realm=0,port=25565,identity=0,world=0,opens=0,max=0;
  const version=()=>realm?'1.21.11':'1.21.1';
  const server=createServer((req,res)=>{
    requests.push(req.method+' '+req.url);
    const reply=JSON.stringify({ok:true,viewers:0,maxSessions:4,version:version(),serverJoin:{address:'sample.invalid',port}});
    // Cross a world boundary while the binding read from the old epoch is still running.
    if(opens===2&&world===0)setTimeout(()=>res.end(reply),500);else res.end(reply);
  });
  const io=new Server(server);
  const avatar=()=>({capturedAt:Date.now(),entity:{isSelf:true,username:'Example',uuid:ids[identity],
    pos:{x:.5+identity,y:64,z:.5},yaw:0,pitch:0},onGround:true,health:20,food:18,velocity:{x:0,y:0,z:0},inventory:[]});
  const biome=()=>({worldKey:'sample:zone'+world,dimension:'overworld',worldRevision:world});
  io.on('connection',socket=>{
    opens++;max=Math.max(max,io.sockets.sockets.size);
    socket.onAny(type=>events.push(type));
    socket.emit('version',version());socket.emit('biome',biome());
    socket.emit('playerEntity',avatar().entity);
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const input=await config(root,'http://127.0.0.1:'+(server.address() as any).port);
  const timer=setInterval(()=>io.emit('avatarState',avatar()),55);
  let service:Awaited<ReturnType<typeof startProfiledGameplayRecording>>|undefined;
  try{
    service=await startProfiledGameplayRecording(input);
    const status=service.status;
    const wait={timeout:8000,interval:80};
    await expect.poll(()=>status().viewer?.samples??0,wait).toBeGreaterThan(0);
    expect(status().activeScopeKey).toBe(input.profiles[0]!.scopeKey);
    // Same loopback socket and name are insufficient evidence after a switch.
    realm=1;
    await expect.poll(()=>status().state,wait).toBe('waiting-for-profile');
    expect(status()).toMatchObject({activeScopeKey:null,viewer:null,bodyControlCalls:0});
    port++;
    await expect.poll(()=>status().viewer?.connected,wait).toBe(true);
    expect(status().activeScopeKey).toBe(input.profiles[1]!.scopeKey);
    expect(status().viewer).toMatchObject({scopeConfirmed:false,samples:0});
    world=1;io.emit('biome',biome());
    await new Promise(r=>setTimeout(r,350));
    expect(status().viewer).toMatchObject({scopeConfirmed:false,samples:0});
    identity=1;
    await expect.poll(()=>status().viewer?.samples??0,wait).toBeGreaterThan(1);
    expect(status().viewer?.minecraftVersion).toBe('1.21.11');
    expect(max).toBe(1);
    expect(opens).toBe(2);
    expect(requests.every(x=>x==='GET /healthz')).toBe(true);
    expect(events).toEqual([]);
    await service.stop();
    expect(JSON.parse(await readFile(input.statusFile,'utf8'))).toMatchObject({state:'stopped',errors:0});
    for(const [i,p] of input.profiles.entries()){
      const rows=await samples(p.directory);
      expect(rows.length).toBeGreaterThanOrEqual(2);
      expect(rows.length%2).toBe(0);
      expect(rows.every(x=>x.scopeKey===p.scopeKey&&x.observation?.minecraftVersion===p.viewer!.expectedVersion&&
        x.observation.dimension==='sample:zone'+i)).toBe(true);
      expect(await readdir(p.sourceDirectory)).toEqual(['recent.json']);
    }
  }finally{
    clearInterval(timer);await service?.stop();await io.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
},30000);
it('rejects ambiguous pins, cross-journal writes and status collisions before opening the archives',async()=>{
  const root=await mkdtemp(join(tmpdir(),'profiled-pins-'));
  try{
    const input=await config(root,'http://127.0.0.1:1');
    const [a,b]=input.profiles;
    await expect(startProfiledGameplayRecording({...input,profiles:[a!,{...b!,viewer:a!.viewer}]})).rejects.toThrow(/Ambiguous/);
    await expect(startProfiledGameplayRecording({...input,statusFile:join(b!.sourceDirectory,'recent.json')})).rejects.toThrow(/separate/);
    await expect(startProfiledGameplayRecording({...input,statusFile:b!.statusFile+'.partial'})).rejects.toThrow(/separate/);
    await expect(startProfiledGameplayRecording({...input,profiles:[a!,{...b!,directory:a!.directory}]})).rejects.toThrow(/separate/);
    expect(await readdir(root)).toEqual(['journals']);
  }finally{await rm(root,{recursive:true,force:true,maxRetries:4});}
});