import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {createMinecraftPlanner,type MinecraftPlannerOptions} from '../src/client/planning-model.ts';
import type {MinecraftPlanningRequest} from '../src/contracts/planning.ts';

const dirs:string[]=[];
const hour=3_600_000;
const input:MinecraftPlanningRequest={trigger:'complex-goal',position:[11,60,3],attempts:[]};
const signal=new AbortController().signal;
function setup() {
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(100*hour);
  const dir=mkdtempSync(join(tmpdir(),'planner-meter-'));
  dirs.push(dir);
  const file=join(dir,'planning-budget-v1.sqlite');
  const calls:string[]=[], results:string[]=[];
  const replies:(number|'deadline'|'network')[]=[];
  vi.stubGlobal('fetch',async (_:string,init:{body:string})=>{
    const {model}=JSON.parse(init.body);
    calls.push(model);
    const status=replies.shift()??200;
    if(status==='deadline')throw new DOMException('timed out','TimeoutError');
    if(status==='network')throw new TypeError('network unavailable');
    if(status!==200)return new Response(null,{status});
    return Response.json({status:'completed',model,output:[{type:'message',role:'assistant',content:[
      {type:'output_text',text:JSON.stringify({next:'确认',verify:'读数',alternative:'先整理'})},
    ]}]});
  });
  const config:MinecraftPlannerOptions={
    url:'https://route.invalid/v1/responses', apiKey:'sensitive-test-value',
    model:'primary-name', alternate:{model:'secondary-name'},budgetDir:dir,
    onResult:x=>results.push(x.budgetReason??x.status),
  };
  const restart=()=>createMinecraftPlanner(config);
  const ask=(request=input)=>restart()(request,signal).then(()=>true,()=>false);
  const later=(n:number)=>vi.setSystemTime(Date.now()+n*hour);
  return {calls,results,config,replies,file,later,ask,restart};
}
afterEach(()=>{
  vi.unstubAllGlobals();vi.useRealTimers();
  for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true,maxRetries:3});
});

describe('planning admissions across instances and restarts',()=>{
  it('keeps an ambiguous attempt single, then uses the alternate for later work once the shared pause expires',async()=>{
    const h=setup();
    h.replies.push('deadline',200,200);
    expect(await h.ask()).toBe(false);
    expect(h.calls).toEqual(['primary-name']);
    h.later(4/60);
    expect(await h.ask()).toBe(false);
    expect(h.calls).toHaveLength(1);
    h.later(1/60);
    expect(await h.ask({...input,position:[20,60,4]})).toBe(true);
    expect(h.calls).toEqual(['primary-name','secondary-name']);
    h.later(55/60);
    expect(await h.ask({...input,position:[21,60,4]})).toBe(true);
    expect(h.calls).toEqual(['primary-name','secondary-name','primary-name']);
  });
  it('does not borrow credit for the next decision after a deadline',async()=>{
    const h=setup();
    Object.assign(h.config,{maxPerHour:1,maxPerDay:2});
    h.replies.push('deadline');
    expect(await h.ask()).toBe(false);
    h.later(0.5);
    expect(await h.ask({...input,position:[24,60,8]})).toBe(false);
    expect(h.calls).toEqual(['primary-name']);
    expect(h.results.at(-1)).toBe('hour');
  });
  it('keeps the primary after the shared pause when there is no distinct standby',async()=>{
    const h=setup();
    h.config.alternate={model:h.config.model};
    h.replies.push('deadline');
    expect(await h.ask()).toBe(false);
    h.later(5/60);
    expect(await h.ask()).toBe(true);
    expect(h.calls).toEqual(['primary-name','primary-name']);
  });
  it.each([401,'network'] as const)('does not redirect later work for non-deadline failure %s',async(reason)=>{
    const h=setup();
    h.replies.push(reason);
    expect(await h.ask()).toBe(false);
    h.later(0.5);
    expect(await h.ask()).toBe(true);
    expect(h.calls).toEqual(['primary-name','primary-name']);
  });

  it('shares the cap, even during a concurrent burst, and does not renew it on a route change',async()=>{
    const h=setup();
    Object.assign(h.config,{maxPerHour:2,maxPerDay:3});
    expect((await Promise.all(Array.from({length:6},()=>h.ask()))).filter(Boolean)).toHaveLength(2);
    expect(h.calls).toHaveLength(2);
    expect(h.results.filter(x=>x==='hour')).toHaveLength(4);
    h.later(1);
    h.config.model='new-primary';
    expect(await h.ask()).toBe(true);
    h.config.alternate={model:'new-standby'};
    expect(await h.ask()).toBe(false);
    expect(h.results.at(-1)).toBe('day');
    h.later(23);
    expect(await h.ask()).toBe(true);
    expect(readFileSync(h.file).toString()).not.toMatch(/new-primary|secondary-name|primary-name|route.invalid|sensitive-test-value|确认/);
  });
  it('charges rejected requests and recovers the preferred provider after a restart',async()=>{
    const h=setup();
    h.replies.push(429,200,200,429,200,200,200,429,200,200);
    expect(await h.ask()).toBe(true);
    h.later(0.5);
    expect(await h.ask()).toBe(true);
    h.later(0.5);
    expect(await h.ask()).toBe(true);
    h.later(1);
    expect(await h.ask()).toBe(true);
    h.later(1);
    expect(await h.ask()).toBe(true);
    h.later(1);
    expect(await h.ask()).toBe(true);
    h.later(1);
    expect(await h.ask()).toBe(true);
    const a='primary-name',b='secondary-name';
    expect(h.calls).toEqual([a,b,b,a,b,b,a,a,b,a]);
  });
  it('persists the complex reserve and refills without admitting a premature retry',async()=>{
    const h=setup();
    const blocked={...input,trigger:'repeated-block' as const};
    h.replies.push(429,200);
    expect(await h.ask(blocked)).toBe(true);
    expect(await h.ask(blocked)).toBe(false);
    expect(h.results.at(-1)).toBe('reserve');
    h.later(0.55);
    expect(await h.ask(blocked)).toBe(true);
    expect(h.calls).toEqual(['primary-name','secondary-name','secondary-name']);
    expect(await h.ask()).toBe(true);
  });
  it('does not bypass a failed auth, a busy store, or corrupt balance by switching routes',async()=>{
    const h=setup();
    h.replies.push(401);
    expect(await h.ask()).toBe(false);
    expect(await h.ask()).toBe(false);
    expect(h.calls).toHaveLength(1);
    h.later(1);
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const db=new DatabaseSync(h.file);
    try {
      db.exec('BEGIN IMMEDIATE');
      expect(await h.ask()).toBe(false);
      expect(h.results.at(-1)).toBe('state');
      db.exec("UPDATE planning_budget SET balance='{}'; COMMIT");
    }finally{db.close();}
    expect(await h.ask()).toBe(false);
    expect(h.results.at(-1)).toBe('state');
    writeFileSync(h.file,'invalid');
    expect(await h.ask()).toBe(false);
    expect(h.calls).toHaveLength(1);
    expect(()=>createMinecraftPlanner({...h.config,budgetDir:'.'})).toThrow(/absolute/);
  });
  it('checks pending work locally before any spending and does not invent a second order',async()=>{
    const h=setup();
    const plan=h.restart();
    const road={...input,goal:{slot:2,revision:3,description:'道路',pending:['核实','施工','验收'],
      checks:['清单 2/2 仍有缺口。修补已经提交，尚未收到结果。']}};
    for(const q of [road,{...input,unresolvedAction:true}]){
      const advice=await plan(q,signal);
      expect(advice.next).toContain('不重派');
      expect(advice.verify).toContain('实测');
      expect(advice.alternative).toContain('独立事项');
    }
    expect(h.calls).toEqual([]);
    expect(await h.ask({...road,trigger:'repeated-block',attempts:[{skill:'build',blocked:'明确失败'}]})).toBe(true);
    expect(await h.ask({...road,goal:{...road.goal,checks:['尚未收到奖励。']}})).toBe(true);
    expect(h.calls).toHaveLength(2);
  });
});
