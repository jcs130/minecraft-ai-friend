import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { MinecraftPlanningRequest } from '../contracts/planning.ts';
import type { MinecraftPlannerOptions } from './planning-model.ts';

const hour = 3_600_000, day = 24 * hour;
type Trigger = MinecraftPlanningRequest['trigger'];
type Reason = 'hour' | 'day' | 'refill' | 'reserve' | 'state';
type Gate = Reason | 'paused' | 'cooldown' | undefined;
type Route = { key:string; until:number; throttled:boolean };
interface Balance {
  version:1; tick:number; credit:number; calls:number[]; pausedUntil:number;
  primary:Route; alternate:Route;
}

function validate(s:Balance): void {
  const time = (n:number) => Number.isSafeInteger(n) && n >= 0;
  const route = (r:Route) => r && typeof r.key==='string' && /^[a-f0-9]{64}$/.test(r.key)
    && time(r.until) && typeof r.throttled==='boolean';
  if (s?.version !== 1 || !time(s.tick) || !time(s.pausedUntil) || !route(s.primary) || !route(s.alternate)
    || !Number.isSafeInteger(s.credit) || s.credit < -day || s.credit > 256*day
    || !Array.isArray(s.calls) || s.calls.length>256 || !s.calls.every((t,i) =>
      time(t) && t<=s.tick && (!i || t>=s.calls[i-1]!))) throw Error('Invalid planning meter');
}

/** One small local transaction per admission or route change. Never hold a
 * database handle during model I/O. A busy/corrupt store must not reset quota.
 * No prompts, API keys, game coordinates, or raw model/endpoint names on disk. */
function updateMeter<T>(dir:string, fresh:()=>Balance, change:(s:Balance)=>T):T {
  const api=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')|undefined;
  if (!api) throw Error('Durable planning meter requires SQLite');
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'planning-budget-v1.sqlite');
  const existing=existsSync(file);
  const db=new api.DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    if (!existing) db.exec('CREATE TABLE IF NOT EXISTS planning_budget(id INTEGER PRIMARY KEY CHECK(id=1), balance TEXT NOT NULL CHECK(length(balance)<=16384))');
    const row=db.prepare('SELECT balance FROM planning_budget WHERE id=1').get();
    if (existing && !row) throw Error('Missing planning meter');
    const s:Balance=row ? JSON.parse(String(row.balance)) : fresh();
    validate(s);
    const value=change(s);
    validate(s);
    const text=JSON.stringify(s);
    if (row?.balance!==text) db.prepare('INSERT OR REPLACE INTO planning_budget(id,balance) VALUES(1,?)').run(text);
    db.exec('COMMIT');
    return value;
  } finally { db.close(); }
}

/** Reserve before network I/O, including unsuccessful calls. In steady mode
 * spread the daily allowance and keep half the initial pool for complex goals.
 * A standby may finish one rejected request, never exceed the rolling caps. */
export function planningMeter(options:MinecraftPlannerOptions) {
  const perHour = options.maxPerHour ?? 8, perDay = options.maxPerDay ?? 48;
  if (![perHour, perDay].every(n => Number.isSafeInteger(n) && n > 0 && n <= 256))
    throw Error('Invalid planning budget');
  const pacing = options.pacing ?? 'steady';
  if (pacing !== 'steady' && pacing !== 'burst') throw Error('Invalid planning pacing');
  const dir=options.budgetDir;
  if (dir !== undefined && (!isAbsolute(dir) || !dir)) throw Error('Planning budget requires an absolute host data directory');
  const capacity = Math.min(perHour, Math.floor(perDay / 12));
  const steady = pacing === 'steady' && capacity >= 3 && perDay < 24 * perHour;
  const reserve = Math.floor(capacity / 2);
  const route=(model:string):Route=>({
    key:createHash('sha256').update(JSON.stringify([options.url,model])).digest('hex'),
    until:0,throttled:false,
  });
  const keys={primary:route(options.model),alternate:route(options.alternate?.model??'')};
  const fresh=():Balance=>({version:1,tick:0,credit:capacity*day,calls:[],pausedUntil:0,
    primary:{...keys.primary},alternate:{...keys.alternate}});
  const memory=fresh();
  const edit=<T>(model:string,action:(s:Balance,r:Route)=>T):T=>{
    const name=model===options.model?'primary':'alternate';
    const change=(s:Balance)=>{
      // A change of provider invalidates that cooldown, not the shared bill.
      if (s[name].key!==keys[name].key) s[name]={...keys[name]};
      return action(s,s[name]);
    };
    return dir ? updateMeter(dir,fresh,change) : change(memory);
  };

  return {
    reserve(model:string, now:number, trigger:Trigger, continuing:boolean):Gate {
      try {
        return edit<Gate>(model,(s,r)=>{
          const at=Math.max(s.tick,now);
          if (s.pausedUntil>at) return 'paused';
          if (r.until>at) return 'cooldown';
          const calls=s.calls.filter(t=>t>at-day);
          if (calls.length>=perDay) return 'day';
          if (calls.filter(t=>t>at-hour).length>=perHour) return 'hour';
          // Integer units of 1/day, so denied probes need no write or refill reset.
          if (steady) {
            const credit=Math.min(capacity*day,s.credit+Math.min(day,at-s.tick)*(perDay-capacity));
            if (!continuing && credit<day) return 'refill';
            if (!continuing && trigger!=='complex-goal' && credit<(reserve+1)*day) return 'reserve';
            s.credit=credit-day;
          }
          s.tick=at;
          calls.push(at);
          s.calls=calls;
        });
      } catch { return 'state'; }
    },
    finish(model:string, status:number|'deadline'|undefined, now:number):boolean {
      try {
        return edit(model,(s,r)=>{
          const at=Math.max(s.tick,now);
          const again=r.throttled && model===options.model && options.alternate && options.alternate.model!==model && pacing!=='burst';
          r.throttled=status===429;
          if (status===200) return false;
          if (status===429 || status===502 || status===503 || status===504) {
            r.until=Math.max(r.until,at+(status===429 ? (again ? 2 : 1)*hour : 5*60_000));
            return true;
          }
          // The server may already have billed a timed-out request. Do not
          // repeat that attempt. Keep the shared quiet period, then let new,
          // independently budgeted work use the configured standby. A later
          // primary probe needs no extra request or renewal of the allowance.
          if (status==='deadline' && model===options.model && options.alternate && options.alternate.model!==model) {
            r.until=Math.max(r.until,at+hour);
          }
          s.pausedUntil=Math.max(s.pausedUntil,at+5*60_000);
          return false;
        });
      } catch { return false; }
    },
  };
}
