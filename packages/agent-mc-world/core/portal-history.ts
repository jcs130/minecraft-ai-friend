import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

/** A lead to recheck, never a path, permission to move, or quest credit. */
export interface PortalLead {
  scope: string;
  from: string;
  to: string;
  at: number[];
  observedAt: number;
  evidence: 'settled' | 'transition-only';
}
const MAX = 24;
const ttl = 7 * 86400_000;
function valid(row: PortalLead) {
  return row && /^[a-f0-9]{64}$/.test(row.scope) &&
    [row.from,row.to].every(w=>typeof w==='string' && /^[a-z0-9_.-]+:[a-z0-9_/.-]{1,150}$/.test(w)) &&
    row.from!==row.to && Array.isArray(row.at) && row.at.length===3 &&
    row.at.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=30_000_000) &&
    Number.isSafeInteger(row.observedAt) && (row.evidence==='settled'||row.evidence==='transition-only');
}
export class PortalHistory {
  private rows: PortalLead[]=[];
  constructor(private readonly file:string|null) {
    if(!file)return;
    try {
      if(statSync(file).size>32768)return;
      const data=JSON.parse(readFileSync(file,'utf8'));
      if(data.version===1&&Array.isArray(data.routes))
        this.rows=data.routes.filter(valid).slice(0,MAX);
    } catch { /* optional cache, the current observation remains authoritative */ }
  }
  remember(row:PortalLead) {
    if(!valid(row))return;
    this.rows=[{...row,at:[...row.at]},...this.rows.filter(r=>
      r.scope!==row.scope || r.from!==row.from || r.to!==row.to)].slice(0,MAX);
    if(!this.file)return;
    try {
      mkdirSync(dirname(this.file),{recursive:true});
      const tmp=this.file+'.'+randomUUID()+'.tmp';
      writeFileSync(tmp,JSON.stringify({version:1,routes:this.rows}),{flag:'wx'});
      renameSync(tmp,this.file);
    } catch { /* A cache write must not lose the original task receipt. */ }
  }
  lookup(scope:string,from:string,to:string,now=Date.now()) {
    const row=this.rows.find(r=>r.scope===scope&&r.from===from&&r.to===to&&now>=r.observedAt&&now-r.observedAt<=ttl);
    return row && {...row,at:[...row.at]};
  }
}
