import { expect, it } from 'vitest';
import { goalAttention } from '../core/goal-attention.ts';
import type { MinecraftGoal } from '../core/goal-board.ts';
import { goalSnapshotLine, staleGoalNotice } from '../core/goal-board.ts';
import { methodHarness } from './method-harness.ts';
import { PlayerObservations } from '../core/player-observation.ts';
import type { Bot } from 'mineflayer';
import { installWorldIdentity } from '../core/world-scope.ts';

const now = 1_800_000_000_000;
const uuid = '12345678-1234-4123-8123-123456789abc';
const player = { name:'Guest_1', uuid, at:now - 1_000 };
const scene = {recent:[player], players:{Guest_1:{uuid}}, entities:[]};
const goal = (slot: number, kind: string, text: string, at = now - 5_000): MinecraftGoal => ({
  slot, kind, text, at, realTime: new Date(at).toISOString(), day: null, blueprint: null,
  plan:{ steps:[{ do:'check', judgment:'see it', state:'pending', verify:null, evidence:null, completedAt:null }], readyAnnounced:false },
});
const social = goal(5,'social','和 Guest_1 参观村庄');
const project = goal(2, 'build', 'work on the house', now);
it('does not resurrect an old blocked first slot at the high-churn threshold', () => {
  const former = {...goal(1,'quest','old dungeon',now),status:'blocked' as const};
  const working = {...goal(5,'gather','spruce wood'), resumedAt:now-50, revision:4};
  working.plan.steps[0].do='look for spruce outside the village';
  const board = [former,project,working];
  const before = JSON.stringify(board);
  const notice = staleGoalNotice(board,900_000,64,goalAttention(board,now));
  expect(notice).toContain('#5 v4 下一步:look for spruce');
  expect(notice).not.toMatch(/old dungeon|#1|#2/);
  expect(staleGoalNotice([former,working],900_000,64)).toContain('#5 v4');
  expect(JSON.stringify(board)).toBe(before);
});
it('respects a verified encounter and gives no assignment when every slot is held or waiting for review', () => {
  const board=[project,social];
  expect(staleGoalNotice(board,900_000,64,goalAttention(board,now,scene))).toContain('#5 v1');
  const held: MinecraftGoal[]=[{...project,status:'paused'}, {...social, status:'blocked'}, {...goal(3,'quest','unreviewed'),plan:{steps:[],readyAnnounced:false}}];
  expect(staleGoalNotice(held,900_000,64)).toContain('暂无可执行步骤');
  expect(staleGoalNotice(held,900_000,64)).not.toMatch(/目标表已空|#\d|Guest_1|unreviewed/);
});
it('keeps a recent named meetup ahead of unrelated updates, then releases attention', () => {
  const goals = [project, social];
  const result = goalAttention(goals, now, scene);
  expect(result.first).toBe(social);
  expect(result.cue).toContain('勿假定已跟上');
  expect(result.ordered).toEqual([social, project]);
  expect(goals).toEqual([project, social]);
  expect(goalAttention(goals, now + 90_000, scene).first).toBe(project);
  expect(goalAttention(goals, now + 700_000, {...scene, recent:[{...player,at:now+700_000}]}).first).toBe(project);
});
it('keeps the fifth slot in a bounded handoff, without losing the other slots or recording progress', () => {
  const board = [...Array.from({length:4}, (_,i) => goal(i+1,'quest', 'a'.repeat(150), now)), social];
  const original = JSON.stringify(board);
  expect(goalSnapshotLine(board).slice(0, 490)).not.toContain('Guest_1');
  const active = goalAttention(board, now, scene);
  expect(goalSnapshotLine(active.ordered).slice(0, 490)).toContain('Guest_1');
  expect(active.ordered).toHaveLength(5);
  expect(JSON.stringify(board)).toBe(original);
});
it('does not infer company from a name prefix, a nickname, a new UUID, an old meeting or a paused project', () => {
  for (const row of [{ text:'Guest_12' },{text:'xGuest_1'}, {text:'来客'}, {status:'paused' as const},
      {status:'blocked' as const}, {kind:'build'}, {at:now}]) {
    expect(goalAttention([project, {...social, ...row}], now, scene).cue).toBeUndefined();
  }
  expect(goalAttention([social], now, {...scene, players:{Guest_1:{uuid:'f'.repeat(32)}}}).cue).toBeUndefined();
  expect(goalAttention([social], now, {...scene, players:{}}).cue).toBeUndefined();
});
it('never carries a visible encounter across a change of body, player departure or world reset', () => {
  const r = methodHarness('1.21.1');
  try {
    const eyes = new PlayerObservations(), bot = r.bot as unknown as Bot;
    Object.assign(bot.world, {raycast: () => null});
    Object.assign(bot.entities,{2:{ ...bot.entity,id:2,uuid,username:'Guest_1',type:'player', position:bot.entity.position.offset(2,0,0)}});
    eyes.sample(bot,()=>false,now);
    expect(eyes.recentEncounters(bot,now)).toHaveLength(1);
    expect(eyes.recentEncounters({...bot},now)).toHaveLength(0);
    eyes.forgetPlayer('Guest_1');
    expect(eyes.recentEncounters(bot,now)).toHaveLength(0);
    Object.assign(bot.world,{raycast:()=>({name:'stone'})});
    eyes.sample(bot,()=>false,now);
    expect(eyes.recentEncounters(bot,now)).toHaveLength(0);
    Object.assign(bot.world,{raycast:()=>null});
    eyes.sample(bot,()=>false,now);
    expect(eyes.recentEncounters(bot,now)).toHaveLength(1);
    eyes.clear();
    expect(eyes.recentEncounters(bot,now)).toHaveLength(0);
  } finally { r.close(); }
});
it('uses the same goal in the actual bounded scene, commitments and idle projection without dispatching work', async () => {
  const r = methodHarness('1.21.1'), bot = r.bot as unknown as Bot;
  const detach=installWorldIdentity(bot);
  try {
    bot._client.emit('login', {worldState:{name:'minecraft:overworld'}});
    const item = r.world.tools().find(t => t.name === 'mc_goal')!;
    const add = (kind:string, text:string, step:string) => item.handler({ add:{ kind,text,plan:[{do:step,judgment:'check with evidence'}]} },
      {role:'test',log:r.host.log});
    await add('social','一起逛村庄','去村口找 Guest_1');
    await add('quest','collect apples','find an orchard');
    const guest = {...bot.entity, id:2, uuid, username:'Guest_1',type:'player',position:bot.entity.position.offset(2,0,0)};
    Object.assign(bot.world, {raycast: () => null});
    Object.assign(bot.entities,{2:guest});
    Object.assign(bot.players,{Guest_1:{uuid,username:'Guest_1',entity:guest}});
    (r.world as any).playerObservations.sample(bot,()=>false);
    const facts = r.world.requestFacts()!;
    const part=(key:string)=>facts.parts!.find(p=>p.key===key)?.text;
    expect(part('commitments')).toContain('Guest_1在身边');
    expect(part('goals')!.indexOf('一起逛村庄')).toBeLessThan(part('goals')!.indexOf('collect apples'));
    expect(facts.idleWork?.goal?.slot).toBe(1);
    expect(r.world.requestFacts()!.parts!.find(p=>p.key==='commitments')?.text).toEqual(part('commitments'));
    expect(r.exec.status().running).toBeNull();
    expect(r.said).toEqual([]);
  } finally { detach();r.close(); }
});
