import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export type Row = Record<string, unknown>;
export type Config = {
  enabled: boolean; python: string; profile: string; realm: string; actor: string;
  bodyUuid: string; continuous: boolean;
};
export type Binding = {
  serverId: string; actorId: string; bootId: string; bodyUuid: string; generation: number; leaseId: string;
};
export type Scene = Binding & {
  worldKey: string; worldUuid: string; sampledAt: number; sequence: number;
  facts: Row; events: Row[]; sceneIncomplete?: boolean;
};
export type Receipt = Binding & {
  requestId: string; status: string; reason: string; terminal: boolean; verified: boolean;
  retryAllowed: false; action?: string; evidence: Row; worldKey?: string; worldUuid?: string; replayed?: boolean;
};
export const record = (v:unknown):v is Row => !!v && typeof v==='object' && !Array.isArray(v);
export const shortId = (v:unknown):v is string => typeof v==='string' && /^[a-zA-Z0-9_-]{8,48}$/.test(v);
export const uuid = (v:unknown):v is string => typeof v==='string'
  && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
export const hash = (item:unknown) => createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0,36);
const role = (v:string) => typeof v==='string' && /^[a-z][a-z0-9_-]{1,39}$/.test(v);
const positive = (v:unknown):v is number => Number.isSafeInteger(v) && Number(v)>0;
const snapshotWorld = (row:Row) => uuid(row.worldUuid) && typeof row.worldKey==='string'
  && /^[a-z0-9_.-]+:[a-z0-9_/.-]{1,96}$/.test(row.worldKey);
const installed = fileURLToPath(new URL('../',import.meta.url));

export function preflight(c:Config) {
  if (c.enabled!==true || typeof c.continuous!=='boolean' || !role(c.actor) || !role(c.realm) ||
      !uuid(c.bodyUuid) || !isAbsolute(c.python) || !isAbsolute(c.profile)) {
    throw Error('Qideng requires a dedicated local ordinary role, its own private profile and Python.');
  }
}

export function same(row:Row|Receipt|Scene, b:Binding, current=true){
  return row.serverId===b.serverId && row.actorId===b.actorId && row.bodyUuid===b.bodyUuid &&
    (!current || row.bootId===b.bootId && row.generation===b.generation && row.leaseId===b.leaseId);
}
export function validReceipt(v:unknown, id:string, b:Binding, current=true):v is Receipt {
  if (!record(v) || v.schemaVersion!==1 || !same(v,b,current) || v.requestId!==id
    || v.retryAllowed!==false || !uuid(v.bootId)|| !uuid(v.leaseId)|| !positive(v.generation)
    || !record(v.evidence) || typeof v.reason!=='string' || typeof v.status!=='string') return false;
  const terminal=['completed','rejected','failed','cancelled','expired'].includes(v.status);
  if (!terminal && !['pending','unknown'].includes(v.status)) return false;
  if (v.terminal!==terminal || v.verified!==terminal) return false;
  return v.status!=='completed' || snapshotWorld(v) && typeof v.action==='string' && positive(v.evidence.sequence);
}
export function validScene(v:Row,b:Binding,after:number,now:number):v is Row & Scene{
  return v.type==='snapshot' && v.schemaVersion===1 && same(v,b) && snapshotWorld(v)
    && positive(v.sampledAt) && now-v.sampledAt>=-250 && now-v.sampledAt<=1500 && positive(v.sequence)
    && v.sequence>after && record(v.facts) && Array.isArray(v.facts.position) && v.facts.position.length===3
    && v.facts.position.every(Number.isFinite) && Array.isArray(v.events) && v.events.every(record);
}

type Pending = { resolve:(p:Row)=>void; reject:()=>void; timeout: NodeJS.Timeout };
export class Seat {
  child?:ChildProcessWithoutNullStreams;
  binding?:Binding;
  methods=new Set<string>();
  unresolved:string[]=[];
  private pending=new Map<string,Pending>();
  private sequence=0;
  private ended=false;
  constructor(private cfg:Config,private detached:()=>void) {}

  async start() {
    preflight(this.cfg);
    if (this.child || this.ended) throw Error('New attachment required');
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
      /^(PATH|TEMP|TMP|TMPDIR|WINDIR|SYSTEMROOT|LANG|LC_ALL|LOCALAPPDATA|HOME)$/i.test(k)));
    const proc=this.child=spawn(this.cfg.python,['-E','-s','-B','-m','host','--profile',this.cfg.profile],
      {cwd:installed,env,stdio:'pipe',windowsHide:true});
    // Child diagnostics never become player messages or model input.
    proc.stderr.resume();
    proc.stdin.on('error',()=>this.drop());
    proc.once('error',()=>this.drop());
    proc.once('close',()=>this.drop());
    const first=this.response('ready',56000);
    const stream=createInterface({input:proc.stdout,crlfDelay:Infinity});
    stream.on('line',(line)=>{
      try{
        if (line.length>262144) throw Error();
        const v=JSON.parse(line);
        if (!record(v)||v.schemaVersion!==1) throw Error();
        const key=v.type==='ready'?'ready':v.callId;
        if(typeof key!=='string')return;
        const pending=this.pending.get(key);
        if(!pending)return;
        clearTimeout(pending.timeout);
        this.pending.delete(key);
        pending.resolve(v);
      } catch { this.drop();proc.stdin.end(); }
    });
    const row=await first;
    if(this.ended || row.protocol!==777 || row.bodyKind!=='paper_player' || row.serverId!==this.cfg.realm ||
       row.actorId!==this.cfg.actor || row.bodyUuid!==this.cfg.bodyUuid || !uuid(row.bootId) || !uuid(row.leaseId)
       || !positive(row.generation) || !Array.isArray(row.methods) || !row.methods.every(m=>typeof m==='string')
       || !Array.isArray(row.unresolvedRequestIds) || !row.unresolvedRequestIds.every(shortId))
      throw Error('Unverified Paper binding');
    this.binding={actorId:row.actorId,serverId:row.serverId,bodyUuid:row.bodyUuid,
      bootId:row.bootId,leaseId:row.leaseId,generation:row.generation};
    this.methods=new Set(row.methods);
    this.unresolved=row.unresolvedRequestIds;
  }

  private drop(){
    if(this.ended)return;
    this.ended=true;
    const bound=this.binding;
    this.binding=undefined;
    for(const work of this.pending.values()){clearTimeout(work.timeout);work.reject();}
    this.pending.clear();
    if(bound)this.detached();
  }

  private response(id:string,ms:number){
    return new Promise<Row>((resolve,reject)=>{
      const failed=()=>reject(Error('No verified reply from local seat'));
      const timeout=setTimeout(()=>{this.pending.delete(id);failed();},ms);
      this.pending.set(id,{resolve,reject:failed,timeout});
    });
  }

  private call(args: Row,ms:number) {
    if(!this.binding || !this.child || this.ended || this.pending.size>5) throw Error('Body not ready');
    const key=randomUUID();
    const data=JSON.stringify({schemaVersion:1,callId:key,...args})+'\n';
    if(Buffer.byteLength(data)>8192)throw Error('Oversize');
    const result=this.response(key,ms);
    this.child.stdin.write(data);
    return result;
  }

  async sample(eventsOnly=false){
    const bound=this.binding!;
    const row=await this.call({op:eventsOnly?'listen':'sample'},4000);
    if(!validScene(row,bound,this.sequence,Date.now())) throw Error('Stale or unavailable observation');
    this.sequence=row.sequence;
    return row;
  }

  async original(id:string,cancel=false){
    const bound=this.binding!;
    if(!shortId(id))throw Error('Missing request');
    const v=await this.call({op:cancel?'cancel':'receipt',requestId:id},5000);
    if(v.type!=='result'||!validReceipt(v.receipt,id,bound,false))throw Error('No verified receipt');
    return v.receipt;
  }

  async submit(s:Scene,id:string,action:string,target:Row,args:Row,signal?:AbortSignal){
    const b=this.binding;
    if(!b||!same(s,b)||!shortId(id)||signal?.aborted||!this.methods.has(action))
      throw Error('Not dispatchable');
    const issuedAt=Date.now();
    const request={...b,schemaVersion:1,issuedAt,expiresAt:issuedAt+14000,worldUuid:s.worldUuid,
      worldKey:s.worldKey,requestId:id,action,target,args};
    const cancel=()=>{void this.original(id,true).catch(()=>{});};
    signal?.addEventListener('abort',cancel,{once:true});
    try {
      const row=await this.call({op:'submit',request},20000);
      const r=row.receipt;
      if(row.type!=='result'||!validReceipt(r,id,b)
        || r.status!=='rejected' && (r.action!==action || r.worldKey!==s.worldKey || r.worldUuid!==s.worldUuid))
        throw Error('No matching receipt');
      return r;
    } finally {signal?.removeEventListener('abort',cancel);}
  }

  async close(){
    const child=this.child;
    if(!child)return;
    this.drop();
    this.child=undefined;
    if(child.exitCode!==null||child.signalCode!==null)return;
    await new Promise<void>((ok)=>{
      const timeout=setTimeout(()=>child.kill(),35000);
      child.once('close',()=>{clearTimeout(timeout);ok();});
      child.stdin.end();
    });
  }
}
