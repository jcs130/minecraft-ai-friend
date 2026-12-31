import { afterEach, expect, it, vi } from 'vitest';
import { parseSteps, SKILL_STEP_SCHEMA, type SkillCall } from '../core/skills.ts';
import { SkillBlocked, type RouteProbe } from '../core/skill-context.ts';
import type { TaskReport } from '../core/executor.ts';
import { goals, gotoGoal, preferExistingRoute, walkOnlyPath } from '../core/travel.ts';
import { methodHarness } from './method-harness.ts';

const route = (status: RouteProbe['status'] = 'complete', extra: Partial<RouteProbe> = {}): RouteProbe =>
  ({ profile: 'walk', status, steps: status === 'noPath' ? 0 : 12, place: 0, breaks: 0, endDist: 0, visited: 10, ...extra });
afterEach(() => vi.useRealTimers());

it.each([
  { probes: [route()], expected: { walkOnly: true, evidence: 'complete' } },
  { probes: [route('partial', { endDist: 20 })], expected: { walkOnly: true, evidence: 'partial' } },
  { probes: [route('timeout')], expected: { walkOnly: true, evidence: 'unconfirmed' } },
  { probes: [route('noPath', { visited: undefined })], expected: { walkOnly: true, evidence: 'unconfirmed' } },
  { probes: null, expected: { walkOnly: true, evidence: 'unconfirmed' } },
  { probes: [route('complete', { breaks: 1 })], expected: { walkOnly: true, evidence: 'unconfirmed' } },
  { probes: [route('noPath')], expected: { walkOnly: false, evidence: 'no-path' } },
])('distinguishes route proof from an incomplete or unavailable search: %j', ({ probes, expected }) => {
  expect(preferExistingRoute(probes)).toEqual(expected);
});

function rig(probes: RouteProbe[] | null = [route()]) {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1'), reports: TaskReport[] = [], choices: unknown[] = [], calls: Array<{ dig: boolean; scaffold: number[]; goal: any }> = [];
  const scaffold = [h.bot.registry.itemsByName.dirt.id];
  const movements = { canDig: true, scafoldingBlocks: scaffold };
  const sample = vi.fn((_at: unknown, _goal: unknown, profiles?: readonly RouteProbe['profile'][]) =>
    probes?.filter(p => !profiles || profiles.includes(p.profile)) ?? null);
  Object.assign(h.exec as any, { opts: { ...(h.exec as any).opts, probeRoutes: sample,
    report: (report: TaskReport) => reports.push(report), diag: { write: (value: unknown) => choices.push(value) } } });
  let run = async (goal: any) => {
    h.bot.entity.position.set(goal.x + .5, goal.y ?? h.bot.entity.position.y, goal.z + .5);
  };
  Object.assign(h.bot.pathfinder, { movements, isMoving: () => false,
    goto: vi.fn(async (goal: any) => {
      h.bot.pathfinder.goal = goal;
      calls.push({ dig: movements.canDig, scaffold: [...movements.scafoldingBlocks], goal });
      await run(goal);
    }) });
  return { ...h, reports, movements, scaffold, choices, calls, sample, run: (f: typeof run) => { run = f; } };
}
async function finish(r: ReturnType<typeof rig>) {
  for (let i = 0; i < 100 && !r.reports.length; i++) await vi.advanceTimersByTimeAsync(20);
  expect(r.reports).toHaveLength(1);
}

it.each(['success', 'noPath'] as const)('checks exactly one bounded walk-only route after path support fails: %s', async status => {
  const r = rig();
  const dest = new goals.GoalBlock(8, 64, 0);
  const probe = vi.fn(function* (movements: typeof r.movements, _from: unknown, goal: typeof dest, options: unknown) {
    expect(movements.canDig).toBe(false);
    expect(movements.scafoldingBlocks).toEqual([]);
    expect(goal).toBe(dest);
    expect(options).toMatchObject({ timeout: 100, tickTimeout: 35 });
    yield { result: { status, path: [{ toBreak: [], toPlace: [] }] } };
  });
  Object.assign(r.bot.pathfinder, { getPathFromTo: probe });
  r.run(async goal => {
    if (r.movements.canDig) {
      Object.assign(r.bot, { pathSupportFailure: { seq: 1, generation: 0, was: 'air', x: 1, y: 63, z: 0, backedOff: true } });
      throw new Error('support packet was never confirmed');
    }
    r.bot.entity.position.set(goal.x + .5, goal.y, goal.z + .5);
  });
  try {
    const outcome = gotoGoal(r.bot, dest, { aborted: () => false } as never).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(250);
    const result = await outcome;
    if (status === 'success') {
      expect(result).toBeUndefined();
      expect(r.calls.map(c => [c.dig, c.scaffold])).toEqual([[true, r.scaffold], [false, []]]);
      expect(r.bot.entity.position.x).toBe(8.5);
    } else {
      expect(result).toBeInstanceOf(SkillBlocked);
      expect((result as Error).message).toContain('搭路支撑');
      expect(r.calls).toHaveLength(1);
    }
    expect(probe).toHaveBeenCalledTimes(1);
    expect(r.movements.canDig).toBe(true);
    expect(r.movements.scafoldingBlocks).toBe(r.scaffold);
  } finally { r.close(); }
});

it('uses a complete existing route even if a cheaper digging route was also supplied', async () => {
  const r = rig([route('complete', { steps: 30 }), { ...route('complete', { steps: 3, breaks: 2 }), profile: 'style' }]);
  try {
    r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => [c.dig, c.scaffold])).toEqual([[false, []]]);
    expect(r.sample.mock.calls[0][2]).toEqual(['walk']);
    expect(r.reports[0]).toMatchObject({ kind: 'done', text: expect.stringContaining('沿现有通路') });
    expect(r.movements.canDig).toBe(true); expect(r.movements.scafoldingBlocks).toBe(r.scaffold);
  } finally { r.close(); }
});

it('permits configured terrain abilities after a bounded noPath search, without claiming terrain was changed', async () => {
  const r = rig([route('noPath')]);
  try {
    r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => c.dig)).toEqual([true]);
    expect(r.reports[0].text).toContain('不代表这些动作实际发生');
  } finally { r.close(); }
});

it('returns the plugged opening in the terminal report of an outward horizontal goto', async () => {
  const r = rig(null);
  try {
    r.set(0,64,-2,'stone_bricks');
    const layers = Array.from({length:4}, (_,y)=>Array.from({length:7},(_,z)=>
      Array.from({length:9},(_,x)=>y===0 || z===1 && (x!==4 || y===3) ? 'minecraft:stone' : 'minecraft:air')));
    (r.exec as any).opts.blueprints=()=>({keys:()=>['home'],get:()=>({
      anchor:[-4,63,-3],blueprint:{size_xyz:[9,4,7],layers},
    })});
    r.run(async()=>{throw Object.assign(new Error('No path to the goal'),{name:'NoPath'});});
    r.exec.submitDetailed([{skill:'goto', at:[64,64,0], groundY:true}]);
    await finish(r);
    expect(r.reports[0].kind).toBe('blocked');
    expect(r.reports[0].text).toMatch(/预留开口.*stone_bricks/);
  } finally { r.close(); }
});

it.each(['NoPath', 'empty-noPath'] as const)('retries at most once with configured abilities after owned %s', async kind => {
  const r = rig(null);
  try {
    r.run(async goal => {
      if (r.calls.length === 1) {
        if (kind === 'empty-noPath') { r.bot.emit('path_update', { status: 'noPath', path: [] }); return; }
        throw Object.assign(new Error('No path to the goal'), { name: 'NoPath' });
      }
      r.bot.entity.position.set(goal.x + .5, goal.y, goal.z + .5);
    });
    r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => c.dig)).toEqual([false, true]);
    expect(r.reports[0].kind).toBe('done');
    expect(r.bot.listenerCount('path_update')).toBe(0);
    expect(r.choices).toContainEqual(expect.objectContaining({ event: 'route-choice', data: expect.objectContaining({ evidence: 'execution-no-path' }) }));
  } finally { r.close(); }
});

it.each(['Timeout', 'PathStopped', 'GoalChanged', 'Error'])('does not turn %s into permission to dig', async name => {
  const r = rig([route('timeout')]);
  try {
    r.run(async () => { r.bot.pathfinder.goal = null; throw Object.assign(new Error(name), { name }); });
    r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => c.dig)).toEqual([false]);
    expect(r.reports[0].kind).toBe('blocked');
    expect(r.movements.canDig).toBe(true); expect(r.movements.scafoldingBlocks).toBe(r.scaffold);
    expect(r.bot.listenerCount('path_update')).toBe(0);
  } finally { r.close(); }
});

it('keeps explicit walkOnly strict and does not loop on a failed fallback', async () => {
  for (const strict of [true, false]) {
    const r = rig(null);
    try {
      r.run(async () => { throw Object.assign(new Error('No path'), { name: 'NoPath' }); });
      r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0], walkOnly: strict }]); await finish(r);
      expect(r.calls.map(c => c.dig)).toEqual(strict ? [false] : [false, true]);
      expect(r.reports[0].kind).toBe('blocked');
    } finally { r.close(); }
  }
});

it('selects each actual long-travel leg from its new start instead of probing the far destination first', async () => {
  const r = rig();
  try {
    r.sample.mockImplementation((at: any) => [route(at.x === 48 ? 'complete' : 'noPath')]);
    r.exec.submitDetailed([{ skill: 'goto', at: [130, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => [c.goal.x, c.dig])).toEqual([[48, false], [130, true]]);
    expect((r.sample.mock.calls[0][0] as any).x).toBe(48);
    expect(r.sample.mock.calls[0][1]).toBe(r.calls[0].goal);
    expect(r.reports[0].kind).toBe('done');
  } finally { r.close(); }
});

it('falls back to configured dig/scaffold after walk timeout only when style/dig proves a complete route', async () => {
  const r = rig([route('timeout'), { ...route('complete', { steps: 10, place: 2 }), profile: 'style' }]);
  try {
    r.run(async goal => {
      if (r.calls.length === 1) { r.bot.pathfinder.goal = null; throw Object.assign(new Error('Timeout'), { name: 'Timeout' }); }
      r.bot.entity.position.set(goal.x + .5, goal.y, goal.z + .5);
    });
    r.exec.submitDetailed([{ skill: 'goto', at: [12, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => c.dig)).toEqual([false, true]);
    expect(r.reports[0].kind).toBe('done');
  } finally { r.close(); }
});

it('degrades a medium-range rough-terrain timeout into 24-block directional XZ segments', async () => {
  const r = rig([route('timeout')]);
  try {
    r.run(async goal => {
      if (r.calls.length === 1) { r.bot.pathfinder.goal = null; throw Object.assign(new Error('Timeout'), { name: 'Timeout' }); }
      r.bot.entity.position.set(goal.x + .5, goal.y ?? 64, goal.z + .5);
    });
    r.exec.submitDetailed([{ skill: 'goto', at: [60, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => c.goal.x)).toEqual([60, 24, 48, 60]);
    expect(r.reports[0].kind).toBe('done');
  } finally { r.close(); }
});

it.each([false, true])('never retries a relocated original request through terrain or directional fallback with walkOnly=%s', async strict => {
  for (const distance of [12, 60]) {
    const r = rig([route(), { ...route('complete', { place: 2 }), profile: 'style' }]);
    try {
      r.run(async () => {
        r.bot.pathfinder.goal = null;
        throw new SkillBlocked('服务器变更了位置，旧路径已失效', [], 'local', 'navigation-location-changed');
      });
      r.exec.submitDetailed([{ skill: 'goto', at: [distance, 64, 0], walkOnly: strict }]);
      await finish(r);
      expect(r.calls).toHaveLength(1);
      expect(r.calls.map(call => call.dig)).toEqual([false]);
      expect(r.reports[0]).toMatchObject({ kind: 'blocked', steps: [{ outcome: 'fail', decision: {
        status: 'blocked', reason: 'navigation-location-changed', retryable: false,
      } }] });
      expect(r.bot.pathfinder.goal).toBeNull();
      expect(r.movements.canDig).toBe(true);
      expect(r.movements.scafoldingBlocks).toBe(r.scaffold);
    } finally { r.close(); }
  }
});

it('preserves another no-dig lease instead of treating fallback as permission to override it', async () => {
  const r = rig(null), release = walkOnlyPath(r.bot as never);
  try {
    r.run(async () => { throw Object.assign(new Error('No path'), { name: 'NoPath' }); });
    r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => c.dig)).toEqual([false]);
    expect(r.movements.canDig).toBe(false); expect(r.movements.scafoldingBlocks).toEqual([]);
    release(); expect(r.movements.canDig).toBe(true); expect(r.movements.scafoldingBlocks).toBe(r.scaffold);
  } finally { release(); r.close(); }
});

it('does not turn cancellation followed by a late NoPath into a new digging attempt', async () => {
  const r = rig(null); let reject!: (error: Error) => void;
  try {
    r.run(() => new Promise((_resolve, fail) => { reject = fail; }));
    r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0] }]);
    await vi.advanceTimersByTimeAsync(20); expect(r.calls).toHaveLength(1);
    r.exec.shutdown(); reject(Object.assign(new Error('No path'), { name: 'NoPath' }));
    await vi.advanceTimersByTimeAsync(20);
    expect(r.calls.map(c => c.dig)).toEqual([false]);
    expect(r.movements.canDig).toBe(true); expect(r.movements.scafoldingBlocks).toBe(r.scaffold);
    expect(r.bot.listenerCount('path_update')).toBe(0);
  } finally { r.close(); }
});

it('prefers a newly observed existing route over an earlier failed search, without adding retries', async () => {
  const r = rig(null);
  try {
    r.sample.mockImplementation(() => r.calls.length ? [route()] : null);
    r.run(async goal => {
      if (r.calls.length === 1) throw Object.assign(new Error('No path'), { name: 'NoPath' });
      r.bot.entity.position.set(goal.x + .5, goal.y, goal.z + .5);
    });
    r.exec.submitDetailed([{ skill: 'goto', at: [8, 64, 0] }]); await finish(r);
    expect(r.calls.map(c => c.dig)).toEqual([false, false]);
    expect(r.reports[0].kind).toBe('done');
  } finally { r.close(); }
});

it.each([
  { walk: 'first', configured: 'first', calls: [false], terminal: 'blocked' },
  { walk: 'detour', configured: 'first', calls: [false, false], terminal: 'done' },
  { walk: 'first', configured: 'dig-detour', calls: [false, true], terminal: 'done' },
])('reprobes a failed walking leg using the actual route ($walk, $configured)', async scenario => {
  const r = rig();
  try {
    r.sample.mockImplementation((_at, _goal, profiles) => {
      const routes: RouteProbe[] = [
        route('complete', { routeSignature: r.calls.length ? scenario.walk : 'first' }),
        route('complete', { profile: 'style', routeSignature: scenario.configured }),
      ];
      return routes.filter(p => !profiles || profiles.includes(p.profile));
    });
    r.run(async goal => {
      if (r.calls.length === 1) throw new Error('fixture walking leg stalled');
      r.bot.entity.position.set(goal.x + .5, goal.y, goal.z + .5);
    });
    r.exec.submitDetailed([{skill: 'goto', at: [8,64,0]}]);
    await finish(r);
    expect(r.calls.map(c => c.dig)).toEqual(scenario.calls);
    expect(r.reports[0].kind).toBe(scenario.terminal);
    if (scenario.terminal === 'blocked') expect(r.reports[0].steps?.[0].decision.reason).toContain('stalled');
  } finally { r.close(); }
});

it.each(['noSupport', 'occupied'] as const)('uses a proven configured route when walking preflight rejects %s', async kind => {
  const r = rig([route('timeout'), { ...route('complete', { place: kind === 'noSupport' ? 1 : 0, breaks: kind === 'occupied' ? 1 : 0 }), profile: 'style' }]);
  try {
    (r.exec as any).opts.probeTarget = () => ({ kind, at: {x:8,y:64,z:0}, block:'dirt' });
    r.exec.submitDetailed([{ skill:'goto', at:[8,64,0], exact:true }]); await finish(r);
    expect(r.reports[0].kind).toBe('done');
    expect(r.calls.map(c=>c.dig)).toEqual([true]);
    expect(r.choices).toContainEqual(expect.objectContaining({event:'route-choice',data:expect.objectContaining({evidence:'configured-route-proven'})}));
  } finally { r.close(); }
});

it.each(['strict', 'no-permission', 'partial', 'timeout'] as const)('preserves target rejection without an authorized complete route: %s', async mode => {
  const r = rig([route('timeout'), { ...route(mode === 'partial' ? 'partial' : mode === 'timeout' ? 'timeout' : 'complete', {place:1}), profile:'style' }]);
  try {
    (r.exec as any).opts.probeTarget=()=>({kind:'noSupport',at:{x:8,y:64,z:0}});
    if(mode==='no-permission') {r.movements.canDig=false;r.movements.scafoldingBlocks=[];}
    r.exec.submitDetailed([{skill:'goto',at:[8,64,0],exact:true,walkOnly:mode==='strict'}]); await finish(r);
    expect(r.reports[0].kind).toBe('blocked');
    expect(r.calls).toHaveLength(0);
  } finally { r.close(); }
});

it('keeps arrival radii opt-in, three-dimensional and distinct from exact positioning', () => {
  const at = [8,64,1], step = { skill:'goto', at, within:5, walkOnly:true };
  expect(parseSteps([step])).toMatchObject({steps:[step]});
  expect(parseSteps([{ ...step, within:1 }])).toEqual(parseSteps([{ skill:'goto', at, walkOnly:true }]));
  expect((SKILL_STEP_SCHEMA.properties as any).within).toMatchObject({minimum:.6,maximum:16});
  for (const extra of [{exact:true},{at:[8,1]}, ...[null,0,-1,5.5,17,'4',true].map(within=>({within}))]) {
    expect(parseSteps([{...step,...extra}])).toHaveProperty('error');
  }
});

it('uses the same radius for planning, movement and receipt without claiming an interaction',async()=>{
  const r=rig();
  // A wall prevents standing on the centre or one of its neighbours.
  r.run(async () => { r.bot.entity.position.set(4.5,64,0.5); });
  const action:SkillCall={skill:'goto',at:[8,64,1],walkOnly:true,within:5};
  r.exec.submitDetailed([action]);await finish(r);
  expect(r.sample.mock.calls[0][1]).toMatchObject({rangeSq:25});
  expect(r.calls).toHaveLength(1);
  expect(r.calls[0]).toMatchObject({dig:false,scaffold:[],goal:{rangeSq:25}});
  expect(r.reports[0]).toMatchObject({kind:'done',text:expect.stringContaining('5 格范围')});
  expect(r.reports[0].text).toContain('交互和交付另看回执');
});

it('reuses physical reach without scheduling movement and keeps vertical distance and exact cells distinct',async()=>{
  const r=rig();
  r.bot.entity.position.set(-3.51,64,-.54);
  const near:SkillCall={skill:'goto',at:[-8,64,0],within:5};
  const noMove=r.exec.submitDetailed([near]);
  expect(noMove.receipt).toContain('5 格范围');
  expect(r.reports).toHaveLength(0);expect(r.calls).toHaveLength(0);
  expect(r.exec.submitDetailed([{...near,at:[-8,70,0]}]).accepted).toBe(true);
  await finish(r);expect(r.calls).toHaveLength(1);
  const exact=rig();
  exact.bot.entity.position.set(-3.51,64,-.54);
  expect(exact.exec.submitDetailed([{skill:'goto',at:[-8,64,0],exact:true}]).accepted).toBe(true);
  await finish(exact);
  expect(exact.calls[0].goal).toBeInstanceOf(goals.GoalBlock);
});

it('a radius dry run uses the area probe even if the centre is occupied',async()=>{
  const r=rig(), centre=vi.fn(()=>({kind:'noStand'}));
  (r.exec as any).opts.probeTarget=centre;
  r.exec.submitDetailed([{skill:'goto',at:[8,64,1],within:4,dryRun:true}]);await finish(r);
  expect(r.sample.mock.calls[0][1]).toMatchObject({rangeSq:16});
  expect(centre).not.toHaveBeenCalled();
  expect(r.calls).toHaveLength(0);
});

it('never credits a resolved pathfinder promise outside the requested area',async()=>{
  const r=rig();
  r.run(async () => { r.bot.entity.position.set(3.5,64,.5); }); // sqrt(26) > 5
  r.exec.submitDetailed([{skill:'goto',at:[8,64,1],within:5,walkOnly:true}]);await finish(r);
  expect(r.reports[0].kind).toBe('blocked');
  expect(r.reports[0].text).not.toContain('已到目标');
});

it('does not count proximity in a different world',async()=>{
  const r=rig();
  r.exec.submitDetailed([{skill:'goto',at:[2,64,0],within:5,dimension:'minecraft:the_nether'}]);await finish(r);
  expect(r.reports[0].kind).toBe('blocked');
  expect(r.calls).toHaveLength(0);
});
