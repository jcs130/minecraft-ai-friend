/** Passive subscriber to an explicitly selected local viewer; no input/control emits. */
import { io, type Socket } from 'socket.io-client';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Vec3 } from 'vec3';
import { normalizeDimension } from '../../core/escape.ts';
import { experienceHash } from '../../core/operation-experience.ts';
import { GAMEPLAY_PROTOCOL, sanitizeGameObservation, type GameplayRecord } from './assessment.ts';
import { GameplayArchive } from './archive.ts';
import { captureVoxelScene, type VoxelScene } from '../../core/voxel-scene.ts';
const require=createRequire(import.meta.url);
export type ViewerObserverOptions={url:string;expectedUsername:string;expectedUuid:string;sampleMs?:number;worldCells?:boolean;
  /** Exact Java protocol/registry; legacy profiles default to 1.21.1. */
  expectedVersion?:'1.21.1'|'1.21.11';
  /** Optional key of the actual world, never a replacement for the verified realm. */
  expectedWorld?:string;
  connectionRead?:{url:string;method?:'GET'|'POST';expectedAddress:string}};
export class ViewerGameplayObserver {
  private socket?:Socket;
  private timer?:ReturnType<typeof setInterval>;
  private retry?:ReturnType<typeof setTimeout>;
  private stopped=false;
  private busy=false;
  private version:string|null=null;
  private dimension:string|null=null;
  private avatar:any=null;
  private receivedAt=0;
  private connectedAt=0;
  private actorMatched=false;
  private actorPosition:{x:number;y:number;z:number}|null=null;
  private scopeConfirmed=false;
  private epoch=randomUUID();
  private sequence=0;
  private chunks=new Map<string,any>();
  private serialized=new Map<string,{bytes:Buffer;updates:Map<string,{x:number;y:number;z:number;stateId:number}>}>();
  private serializedBytes=0;
  private cachedUpdates=0;
  private evictedColumns=0;
  private Chunk:any;
  private reconnects=0;
  private failures=0;
  private samples=0;
  private receivedColumns=0;
  private missingPositionColumns=0;
  private oversizedColumns=0;
  private bindingAt=0;
  private bindingRead=false;
  private worldRevision?: number;
  private readonly viewerBinding:boolean;
  private readonly registryVersion:string;
  private readonly expectedWorld:string|null;
  private permitsWorld(){return !this.expectedWorld || this.dimension===this.expectedWorld;}
  private identityTimer?:ReturnType<typeof setInterval>;
  constructor(private readonly options:ViewerObserverOptions,private readonly scopeKey:string,private readonly archive:GameplayArchive|null,
    private readonly onObservation?:(row:GameplayRecord)=>Promise<void>){
    const url=new URL(options.url);
    if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.search||url.hash||!['','/'].includes(url.pathname))throw Error('Select one explicit localhost viewer URL');
    if(!/^[\w.-]{1,64}$/.test(options.expectedUsername)||!/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(options.expectedUuid))throw Error('Actual viewer player identity required');
    if(options.sampleMs!==undefined&&(!Number.isInteger(options.sampleMs)||options.sampleMs<100||options.sampleMs>10000))throw Error('Viewer sampleMs must be 100..10000');
    this.viewerBinding=!!options.connectionRead && options.connectionRead.url===new URL('/healthz',url).href;
    this.registryVersion=options.expectedVersion===undefined?'1.21.1':options.expectedVersion;
    if(!['1.21.1','1.21.11'].includes(this.registryVersion))throw Error('Unsupported explicit viewer version');
    if(this.registryVersion!=='1.21.1'&&!this.viewerBinding)throw Error('Explicit newer viewer requires a pinned health binding');
    if(options.expectedWorld!==undefined && (typeof options.expectedWorld!=='string' ||
        !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(options.expectedWorld) || options.expectedWorld.length>120))throw Error('Explicit world key required');
    this.expectedWorld=options.expectedWorld??null;
    if(options.connectionRead){const identity=new URL(options.connectionRead.url);
      if(this.viewerBinding&&options.connectionRead.method==='POST')throw Error('Viewer health is read-only');
      if(identity.protocol!=='http:'||identity.hostname!=='127.0.0.1'||identity.username||identity.password||identity.search||identity.hash||!this.viewerBinding&&!/(?:\/state|\.state|\/status)$/.test(identity.pathname)
        ||!['GET','POST'].includes(options.connectionRead.method??'GET')||!/^[\w.:[\]-]+:\d+$/.test(options.connectionRead.expectedAddress))throw Error('Configure one explicit read-only local connection-state endpoint');}
  }
  status(){return {minecraftVersion:this.version,worldKey:this.permitsWorld()?this.dimension:null,connected:this.socket?.connected??false,actorMatched:this.actorMatched,scopeConfirmed:this.scopeConfirmed,
    samples:this.samples,sourceAgeMs:this.receivedAt?Date.now()-this.receivedAt:null,loadedColumns:this.chunks.size,failures:this.failures,reconnects:this.reconnects,
    receivedColumns:this.receivedColumns,missingPositionColumns:this.missingPositionColumns,oversizedColumns:this.oversizedColumns,
    serializedColumns:this.serialized.size,serializedBytes:this.serializedBytes,cachedBlockUpdates:this.cachedUpdates,evictedColumns:this.evictedColumns,
    bindingSource:this.viewerBinding?'viewer-join-and-pinned-identity':this.options.connectionRead?'host-connection-state-and-viewer-identity':'same-scope-live-operation',bindingAgeMs:this.bindingAt?Date.now()-this.bindingAt:null,
    exactControlsKnown:false,serverTruthKnown:false,motorImitationReady:false};}
  confirmScope(row:GameplayRecord){
    if(this.options.connectionRead||!this.permitsWorld())return;
    const state=row.after??row.before,p=this.avatar?.entity?.pos;
    if(row.kind==='operation'&&row.scopeKey===this.scopeKey&&this.actorMatched&&Date.parse(row.updatedAt)>=this.connectedAt&&state&&state.dimension&&normalizeDimension(state.dimension)===this.dimension
      &&state.position&&p&&Date.now()-Date.parse(state.at)<5000&&Math.hypot(state.position[0]-p.x,state.position[1]-p.y,state.position[2]-p.z)<16)this.scopeConfirmed=true;
  }
  start(){if(this.timer||this.stopped)throw Error('Viewer observer is single use');this.timer=setInterval(()=>{void this.sample();},this.options.sampleMs??500);
    if(this.options.connectionRead)this.identityTimer=setInterval(()=>{void this.refreshBinding();},15000);void this.connect();}
  private clearColumns(){this.chunks.clear();this.serialized.clear();this.serializedBytes=0;this.cachedUpdates=0;}
  private dropColumn(key:string){const value=this.serialized.get(key);if(value){this.serializedBytes-=value.bytes.length;this.cachedUpdates-=value.updates.size;}this.serialized.delete(key);this.chunks.delete(key);}
  private boundColumns(p:{x:number;z:number}){
    while(this.serialized.size>256||this.serializedBytes>64*1024*1024){let farthest='',distance=-1;
      for(const key of this.serialized.keys()){const [x,z]=key.split(',').map(Number),d=Math.abs(x-Math.floor(p.x/16))+Math.abs(z-Math.floor(p.z/16));if(d>distance){distance=d;farthest=key;}}
      this.dropColumn(farthest);this.evictedColumns++;
    }
  }
  private hydrateColumns(p:{x:number;z:number},radius=1){
    const cx=Math.floor(p.x/16),cz=Math.floor(p.z/16);
    for(const key of this.chunks.keys()){const [x,z]=key.split(',').map(Number);if(Math.abs(x-cx)>radius||Math.abs(z-cz)>radius)this.chunks.delete(key);}
    if(!this.Chunk)return;
    for(let x=cx-radius;x<=cx+radius;x++)for(let z=cz-radius;z<=cz+radius;z++){
      const key=`${x},${z}`,raw=this.serialized.get(key);if(this.chunks.has(key)||!raw)continue;
      try{const column=this.Chunk.fromJson(raw.bytes.toString('utf8'));
        for(const u of raw.updates.values())column.setBlockStateId(new Vec3((u.x%16+16)%16,u.y,(u.z%16+16)%16),u.stateId);
        this.chunks.set(key,column);
      }catch{this.failures++;this.dropColumn(key);}
    }
  }
  /** Passive illustration/perception export; realm verification remains explicit evidence. */
  readScene(options:{radius:number;below:number;above:number;eyeHeight:number;fovDegrees:number}):VoxelScene {
    if(this.stopped||!this.socket?.connected||!this.actorMatched||!this.avatar||this.version!==this.registryVersion||!this.dimension||!this.permitsWorld()
        ||(this.options.connectionRead&&(!this.scopeConfirmed||Date.now()-this.bindingAt>30000))||Date.now()-this.receivedAt>2000)
      throw Error('A fresh pinned viewer player and loaded scene are required');
    const {radius,below,above}=options;
    if(![radius,below,above].every(n=>Number.isInteger(n)&&n>=0&&n<=64))throw Error('Explicit scene extents must be 0..64');
    if((2*radius+1)**2*(below+above+1)>250000)throw Error('Scene volume exceeds 250000 cells');
    const p=this.avatar.entity.pos;
    this.hydrateColumns(p,Math.ceil(radius/16)+1);
    return captureVoxelScene({source:{kind:'client-loaded-chunks',minecraftVersion:this.version,dimension:this.dimension,
      username:this.options.expectedUsername,uuid:this.options.expectedUuid,realmVerified:this.scopeConfirmed,connectionEpoch:this.epoch},
      feet:[p.x,p.y,p.z],yaw:this.avatar.entity.yaw,pitch:this.avatar.entity.pitch,
      eyeHeight:options.eyeHeight,fovDegrees:options.fovDegrees,
      bounds:{min:[Math.floor(p.x)-radius,Math.floor(p.y)-below,Math.floor(p.z)-radius],
        max:[Math.floor(p.x)+radius,Math.floor(p.y)+above,Math.floor(p.z)+radius]},
      blockAt:(x,y,z)=>this.chunks.get(`${Math.floor(x/16)},${Math.floor(z/16)}`)?.getBlock(new Vec3((x%16+16)%16,y,(z%16+16)%16))});
  }
  private worldSince=0;
  private reset(){this.worldSince=0;this.receivedAt=0;this.avatar=null;this.actorPosition=null;this.clearColumns();this.actorMatched=false;this.scopeConfirmed=false;this.bindingAt=0;this.version=null;this.Chunk=null;this.dimension=null;this.worldRevision=undefined;this.epoch=randomUUID();this.sequence=0;}
  private async refreshBinding(){
    const check=this.options.connectionRead;if(!check||this.bindingRead||this.stopped||!this.socket?.connected)return;this.bindingRead=true;
    const epoch=this.epoch;
    try{const method=check.method??'GET';const response=await fetch(check.url,{method,redirect:'error',signal:AbortSignal.timeout(4000),
      ...(method==='POST'?{headers:{'Content-Type':'application/json'},body:'{"args":[]}'}:{})});
      if(!response.ok)throw Error('Connection read unavailable');const value=await response.json() as any;
      if(epoch!==this.epoch||this.stopped||!this.socket?.connected)return;
      if(this.viewerBinding){
        const join=value.serverJoin;
        const matched=value.ok===true&&value.version===this.registryVersion&&typeof join?.address==='string'&&Number.isInteger(join.port)
          &&join.address+':'+join.port===check.expectedAddress;
        this.bindingAt=matched?Date.now():0;
        this.scopeConfirmed=matched&&this.actorMatched&&this.permitsWorld();
        return;
      }
      const address=value.address??(typeof value.server?.host==='string'&&Number.isInteger(value.server?.port)?`${value.server.host}:${value.server.port}`:null);
      const live=value.reachable===true||['connected','ready'].includes(value.connection?.phase);
      const actual=value.server?.actualVersion;if(address!==check.expectedAddress||!live||(actual&&actual!==this.version)){
        this.bindingAt=0;this.scopeConfirmed=false;return;}
      if(value.server?.username&&value.server.username!==this.options.expectedUsername){this.bindingAt=0;this.scopeConfirmed=false;return;}
      this.bindingAt=Date.now();this.scopeConfirmed=this.actorMatched&&this.permitsWorld();
    }catch{this.failures++;if(epoch===this.epoch){this.bindingAt=0;this.scopeConfirmed=false;}}finally{
      this.bindingRead=false;
      // If a dimension changed during the GET, its result was discarded above.
      // Coalesce any such changes into one new read for the latest epoch.
      if(epoch!==this.epoch&&this.permitsWorld()&&!this.stopped&&this.socket?.connected)void this.refreshBinding();
    }
  }
  private async connect(){
    if(this.stopped)return;
    try{
      const response=await fetch(new URL('/healthz',this.options.url),{redirect:'error',signal:AbortSignal.timeout(4000)});
      if(!response.ok)throw Error('Viewer unavailable');
      const info=await response.json() as any;
      if(info.ok!==true||info.version!==this.registryVersion||!Number.isInteger(info.viewers)||info.viewers<0
        ||!Number.isSafeInteger(info.maxSessions)||info.maxSessions<0
        ||(info.maxSessions>0&&info.viewers>=info.maxSessions))throw Error('Viewer unavailable/busy or incompatible');
      if(this.viewerBinding&&(!info.serverJoin||info.serverJoin.address+':'+info.serverJoin.port!==this.options.connectionRead!.expectedAddress))throw Error('Viewer server mismatch');
      if(this.stopped)return;
      this.reset();this.connectedAt=Date.now();
      const socket=this.socket=io(this.options.url,{transports:['websocket'],reconnection:false,timeout:4000,
        query:this.options.worldCells===false?{overlay:'1'}:{},extraHeaders:{Origin:new URL(this.options.url).origin}});
      socket.on('version',value=>{
        if(this.socket!==socket||this.stopped||!socket.connected)return;
        try{
          if(value!==this.registryVersion||require('minecraft-data')(value)?.version?.minecraftVersion!==value)
            throw Error('Viewer registry mismatch');
          this.Chunk=require('prismarine-chunk')(value);
          this.version=value;
        }catch{this.failures++;socket.disconnect();}
      });
      socket.on('biome',value=>{
        const key=this.expectedWorld?value?.worldKey:(value?.worldKey??value?.dimension);
        const world=typeof key==='string'&&/^[\w:./-]{1,120}$/.test(key)?normalizeDimension(key):null;
        const revision=Number.isSafeInteger(value?.worldRevision)?value.worldRevision:undefined;
        if(this.dimension && (this.dimension!==world || this.worldRevision!==revision)){
          this.clearColumns();this.avatar=null;this.actorPosition=null;this.scopeConfirmed=false;this.actorMatched=false;
          this.worldSince=Date.now();this.receivedAt=0;
          this.epoch=randomUUID();this.sequence=0;this.bindingAt=0;this.connectedAt=Date.now();
          void this.refreshBinding();
        }
        this.dimension=world;this.worldRevision=revision;
        if(!this.permitsWorld())this.scopeConfirmed=false;
      });
      socket.on('playerEntity',entity=>this.match(entity));
      socket.on('avatarState',value=>{
        if(!this.permitsWorld())return;
        const at=value?.capturedAt;
        if(this.worldSince&&at<this.worldSince)return;
        if(!this.match(value?.entity))return;
        if(typeof at!=='number'||!Number.isFinite(at)||Date.now()-at>2000||at>Date.now()+1000||
            ![value.entity.pos?.x,value.entity.pos?.y,value.entity.pos?.z].every(Number.isFinite))return;
        this.avatar=value;this.receivedAt=Date.now();
      });
      socket.once('connect',()=>{void this.refreshBinding();});
      socket.on('loadChunk',value=>{
        if(!this.permitsWorld())return;
        this.receivedColumns++;
        // Cold registry initialization can make the first avatar stale. A pinned self
        // position still bounds chunk caching, never substituting for a body sample.
        const p=this.actorPosition;
        if(!p){this.missingPositionColumns++;return;}
        if(typeof value?.chunk==='string'&&value.chunk.length>4*1024*1024){this.oversizedColumns++;return;}
        if(!this.Chunk||typeof value?.chunk!=='string'||!Number.isInteger(value.x)||!Number.isInteger(value.z)||value.x%16||value.z%16)return;
        // WorldView sends only newly exposed edge columns after movement. Keep bounded
        // serialized columns across its whole footprint; decode just the local 3x3.
        const key=`${value.x/16},${value.z/16}`;this.dropColumn(key);
        const bytes=Buffer.from(value.chunk,'utf8');if(bytes.length>4*1024*1024){this.oversizedColumns++;return;}
        this.serialized.set(key,{bytes,updates:new Map()});this.serializedBytes+=bytes.length;this.boundColumns(p);
      });
      socket.on('unloadChunk',v=>this.dropColumn(`${v?.x/16},${v?.z/16}`));
      socket.on('blockUpdate',v=>{const p=v?.pos;if(!p||![p.x,p.y,p.z,v.stateId].every(Number.isSafeInteger)||v.stateId<0)return;
        const key=`${Math.floor(p.x/16)},${Math.floor(p.z/16)}`,raw=this.serialized.get(key),cell=`${p.x},${p.y},${p.z}`;
        if(raw){if(!raw.updates.has(cell)){if(raw.updates.size>=4096||this.cachedUpdates>=16384){this.dropColumn(key);this.evictedColumns++;return;}this.cachedUpdates++;}
          raw.updates.set(cell,{x:p.x,y:p.y,z:p.z,stateId:v.stateId});}
        try{this.chunks.get(key)?.setBlockStateId(new Vec3((p.x%16+16)%16,p.y,(p.z%16+16)%16),v.stateId);}catch{this.failures++;this.dropColumn(key);}});
      socket.on('viewerReset',()=>socket.disconnect());
      socket.on('viewerBusy',()=>socket.disconnect());
      socket.once('disconnect',()=>{this.reset();this.schedule();});
      socket.once('connect_error',()=>{socket.disconnect();this.reset();this.schedule();});
    }catch{this.failures++;this.schedule();}
  }
  private match(entity:any):boolean {
    const valid=entity?.isSelf===true&&entity.username===this.options.expectedUsername&&typeof entity.uuid==='string'
      &&entity.uuid.replaceAll('-','').toLowerCase()===this.options.expectedUuid.replaceAll('-','').toLowerCase();
    if(!valid){this.receivedAt=0;this.actorMatched=false;this.scopeConfirmed=false;this.avatar=null;this.actorPosition=null;this.clearColumns();return false;}
    if(entity.pos&&[entity.pos.x,entity.pos.y,entity.pos.z].every(x=>typeof x==='number'&&Number.isFinite(x)))this.actorPosition={...entity.pos};
    this.actorMatched=true;if(this.options.connectionRead&&this.bindingAt&&Date.now()-this.bindingAt<=30000)this.scopeConfirmed=this.permitsWorld();return true;
  }
  private schedule(){if(this.stopped||this.retry)return;this.reconnects++;this.retry=setTimeout(()=>{this.retry=undefined;void this.connect();},15000);}
  private async sample(){
    if(this.options.connectionRead&&Date.now()-this.bindingAt>30000)this.scopeConfirmed=false;
    if(!this.archive)return;
    if(this.busy||this.stopped||!this.socket?.connected||this.version!==this.registryVersion||!this.dimension||!this.permitsWorld()||!this.scopeConfirmed||!this.actorMatched||!this.avatar||Date.now()-this.receivedAt>2000)return;
    this.busy=true;
    try{
      const epoch=this.epoch,dimension=this.dimension,minecraftVersion=this.version;
      const v=this.avatar,p=v.entity.pos,inventory:Record<string,number>=Object.create(null);
      if(!p||![p.x,p.y,p.z].every(x=>typeof x==='number'&&Number.isFinite(x)))return;
      for(const item of Array.isArray(v.inventory)?v.inventory:[])if(item&&typeof item.name==='string'&&/^[\w:./-]{1,120}$/.test(item.name)&&!['__proto__','constructor','prototype'].includes(item.name)&&Number.isSafeInteger(item.count)&&item.count>=0)inventory[item.name]=(inventory[item.name]??0)+item.count;
      const voxels:number[]=[],stateIds:number[]=[];
      this.hydrateColumns(p);
      for(let x=-3;x<=3;x++)for(let y=-2;y<=2;y++)for(let z=-3;z<=3;z++){
        const wx=Math.floor(p.x)+x,wy=Math.floor(p.y)+y,wz=Math.floor(p.z)+z;
        const column=this.chunks.get(`${Math.floor(wx/16)},${Math.floor(wz/16)}`);
        let block:any;try{block=column?.getBlock(new Vec3((wx%16+16)%16,wy,(wz%16+16)%16));}catch{block=null;}
        voxels.push(block?1|(block.shapes?.length?2:0)|(block.name==='lava'?4:0)|(['lava','water'].includes(block.name)?8:0):0);stateIds.push(block?.stateId??-1);
      }
      const observation=sanitizeGameObservation({at:new Date(v.capturedAt).toISOString(),dimension,minecraftVersion,position:p,velocity:v.velocity,yaw:v.entity.yaw,
        onGround:typeof v.onGround==='boolean'?v.onGround:null,health:v.health,food:v.food,oxygen:v.oxygen,inventory:Array.isArray(v.inventory)?inventory:null,
        voxels,controls:[...(v.sprinting===true?['sprint']:[]),...(v.sneaking===true?['sneak']:[])],controlsKnown:false,coverage:'viewer-client-local-voxels',
        receivedAt:new Date(this.receivedAt).toISOString(),worldAt:new Date().toISOString()});
      if(!observation)return;
      const id=experienceHash([this.scopeKey,this.epoch,++this.sequence,observation.at]);
      const record:GameplayRecord={protocol:GAMEPLAY_PROTOCOL,id,sourceId:id,revision:id,scopeKey:this.scopeKey,run:`viewer-${this.epoch}`,
        at:observation.at,updatedAt:observation.at,kind:'observation',tool:null,operations:[],intents:[],controller:'unknown',sessionId:null,decisionId:null,methodId:null,
        methodRevision:null,memoryRefs:[],phase:null,terminal:null,dispatch:null,elapsedMs:null,before:null,after:null,observation,
        assessment:{label:'unknown',reasons:['passive-state-not-an-expert-action-label'],signals:[],trainingUse:'context-only',goalVerified:false},sourceHash:id,previousRevision:null,
        boundary:this.options.connectionRead?'configured-server-status-plus-pinned-viewer-identity':'same-scope-live-operation-confirmed',executionId:null,effects:[],decision:null,requestId:null};
      // Freeze the pair before yielding. A realm transition may arrive during the first append.
      const environment=sanitizeGameObservation({at:observation.worldAt,dimension,minecraftVersion,position:p,health:null,food:null,inventory:null,stateIds,coverage:'client-loaded-only-not-independent-server-truth',receivedAt:observation.receivedAt});
      await this.archive.append(record);
      await this.archive.append({...record,id:experienceHash([id,'environment']),kind:'environment',at:environment!.at,updatedAt:environment!.at,observation:environment});this.samples++;
      if(this.epoch===epoch&&this.scopeConfirmed&&!this.stopped)await this.onObservation?.(record);
    }catch{this.failures++;}finally{this.busy=false;}
  }
  async stop(){this.stopped=true;if(this.timer)clearInterval(this.timer);if(this.identityTimer)clearInterval(this.identityTimer);if(this.retry)clearTimeout(this.retry);this.socket?.disconnect();while(this.busy||this.bindingRead)await new Promise(done=>setTimeout(done,10));this.reset();}
}
