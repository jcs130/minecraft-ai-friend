import {expect,it} from 'vitest';
import {claimsGroupArrival, GoalFeasibility, type GoalRequirement} from '../core/goal-feasibility.ts';
import {installServerChatPolicy} from '../core/server-profiles.ts';
const need:GoalRequirement={attempt:'a',label:'同步开关',required:2,confirmed:1,expiresAt:2_000_000,slots:[2],invite:'联系 {account}',verify:'核实结果'};
const online=[{account:'Alpha',familiarity:1},{account:'Beta',familiarity:2},{account:'§eFake',familiarity:3}];

it('replans from unique missing-prerequisite attempts, not snapshots, without implying consent',()=>{
  const f=new GoalFeasibility();
  for (const id of ['run1','run1','run2']) f.shortfall('one',id);
  expect(f.evaluate('one',need,online,0)).toMatchObject({shortfalls:2,phase:'invite',partner:'Beta'});
  f.submitted('one','BETA',100);
  expect(f.evaluate('one',need,online,200)?.phase).toBe('waiting');
  expect(f.evaluate('one',need,online,75100)?.partner).toBe('Alpha');
  f.submitted('one','Alpha',80000);
  expect(f.evaluate('one',need,online,160000)?.phase).toBe('defer');
  expect(f.evaluate('one',need,online,900100)?.partner).toBe('Beta');
  expect(f.evaluate('two',need,online,101)).toMatchObject({shortfalls:0,partner:'Beta'});
});
it('respects the actual invitation window even after a goal change, without blocking confirmed partners',()=>{
  const f=new GoalFeasibility();
  const pending={...need,waitingUntil:180_000};
  expect(f.evaluate('revised',pending,online,99_000)?.phase).toBe('waiting');
  expect(f.evaluate('revised',{...pending,confirmed:2},online,99_000)?.phase).toBe('ready');
  expect(f.evaluate('revised',pending,online,180_000)?.phase).toBe('invite');
});
it('removes missing partners, respects actual changes, busy periods and expiry',()=>{
  const f=new GoalFeasibility();
  f.submitted('one','Beta',100);
  expect(f.evaluate('one',need,online.slice(0,1),200)?.partner).toBe('Alpha');
  expect(f.evaluate('one',need,[],200)?.phase).toBe('defer');
  expect(f.evaluate('one',{...need,busy:true},online,200)?.phase).toBe('engaged');
  expect(f.evaluate('one',{...need,confirmed:2},online,200)?.phase).toBe('ready');
  expect(f.evaluate('one',need,online,need.expiresAt)).toBeUndefined();
});
it('does not prefer passive co-presence to real contacts or prompt strangers after a timeout',()=>{
  const f=new GoalFeasibility();
  const peers=[{account:'TabOnly',familiarity:80,directContact:false},
    {account:'Partner',familiarity:15,directContact:true},{account:'Friend',familiarity:100,directContact:true}];
  expect(f.evaluate('one',need,peers,0)?.partner).toBe('Friend');
  f.submitted('one','Friend',1);
  expect(f.evaluate('one',need,peers,76000)?.partner).toBe('Partner');
  f.submitted('one','Partner',76001);
  expect(f.evaluate('one',need,peers,160000)?.phase).toBe('defer');
});
it('parks the route through the actual channel cooldown without probing by sending',()=>{
  const f=new GoalFeasibility();
  const peers=online.map(p=>({...p,availableAt:300000}));
  f.submitted('one','Beta',0);
  expect(f.evaluate('one',need,peers,76000)).toMatchObject({phase:'defer'});
  expect(f.evaluate('one',need,peers,300000)?.partner).toBe('Alpha');
});
it('only accounts for dispatched commands, never auth, rejection or failed sends',()=>{
  const sent:string[]=[];
  const bot={chat:(msg:string)=>{if(msg==='/bad')throw Error('no');}};
  installServerChatPolicy(bot,{commands:{minIntervalMs:0}},Date.now,
    x=>x==='/reject'?'busy':null,x=>sent.push(x));
  bot.chat('/login x');bot.chat('/group Beta');
  expect(()=>bot.chat('/bad')).toThrow();expect(()=>bot.chat('/reject')).toThrow();
  expect(sent).toEqual(['/group Beta']);
});

it('defers an assembled roster without participation proof, even when another friend is available',()=>{
  const f=new GoalFeasibility();
  const full={...need,confirmed:2,participationReady:false,verify:'核实同一地点'};
  const result=f.evaluate('one',full,online,0);
  expect(result?.phase).toBe('defer');
  expect(result?.cue).toContain('核实同一地点');
  expect(result?.cue).toContain('仅名单人数达标');
  expect(result?.cue).not.toContain('人齐');
  expect(result?.partner).toBeUndefined();
  expect(f.evaluate('one',{...full,waitingUntil:180000},online,2000)?.phase).toBe('defer');
  expect(f.evaluate('one',{...full,participationReady:true},online,3000)?.phase).toBe('ready');
  expect(f.evaluate('one',full,online,4000)?.phase).toBe('defer');
  expect(f.evaluate('one',{...full,busy:true},online,5000)?.phase).toBe('engaged');
  expect(f.evaluate('one',{...need,participationReady:true},online,6000)?.phase).toBe('invite');
  expect(f.evaluate('one',{...need,confirmed:2},online,7000)?.phase).toBe('ready');
  expect(f.evaluate('one',full,online,need.expiresAt)).toBeUndefined();
});

it('recognizes an asserted group arrival, not an invite, personal arrival or a plan',()=>{
  for (const phrase of ['Alex，集合平台人齐了，来开第2层！','我们都到齐了！','大家都到了。','大家已经都到齐了','队友都到场了','队友已经到齐啦','We are all here!']) {
    expect(claimsGroupArrival(phrase),phrase).toBe(true);
  }
  for (const phrase of ['人齐了吗？','人齐了没','人齐了？','等人齐了，喊我','人齐了就开','我到了，来集合吧',
    '大家都到了吗','人还没到齐','我以为人齐了','他说“人齐了”','材料都到齐了','物品和机器人齐了','两只伙伴都到了','不是人齐了','在线 2/2，等队友',
    '等大家到齐再出发','装备都齐了！','When we are all here, start','Are we all here?']) {
    expect(claimsGroupArrival(phrase),phrase).toBe(false);
  }
});

it('does not infer an invitation or readiness from a past requirement awaiting recheck',()=>{
  const f=new GoalFeasibility();
  for(const confirmed of [0,1,2,3]){
    const lastSeen={...need,confirmed,participationReady:true,recheckOnly:true};
    const answer=f.evaluate('one',lastSeen,online,0)!;
    expect(answer.phase).toBe('defer');
    expect(answer.partner).toBeUndefined();
    expect(answer.cue).toMatch(/条件待核.*不依赖组队.*核实结果/u);
    expect(answer.cue).not.toMatch(/Alpha|Beta|达标|已确认/u);
    expect(f.evaluate('one',{...lastSeen,busy:true},online,0)?.phase).toBe('engaged');
    expect(f.evaluate('one',lastSeen,online,lastSeen.expiresAt)).toBeUndefined();
  }
  expect(f.evaluate('one',need,online,1)?.phase).toBe('invite');
});
