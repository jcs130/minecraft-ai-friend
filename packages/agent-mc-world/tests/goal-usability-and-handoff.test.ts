import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { requestsGameAction } from '../core/game-chat-lane.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { deferToolParameters, GOAL_PLAN_OUTLINE } from '../src/client/tool-help.ts';
import { parameterValidator } from '../src/contracts/tool-parameters.ts';
import { methodHarness } from './method-harness.ts';

const tmpDirs: string[] = [];
const harnesses: ReturnType<typeof methodHarness>[] = [];

afterEach(() => {
  for (const r of harnesses.splice(0)) r.close();
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('mc_goal usability and player goal-suggestion handoff', () => {
  it('accepts only an unambiguous numeric pause plus reason, preserving schema and operation boundaries',()=>{
    const tool=MINECRAFT_TOOL_DECLS.find(t=>t.name==='mc_goal')!;
    const outline=deferToolParameters(tool)!;
    const pair={pause:1,reason:'缺红石'};
    expect(outline.validate(pair)).toBeUndefined();
    expect(parseGoal(pair)).toEqual(parseGoal({pause:{slot:1,reason:pair.reason}}));
    for(const bad of [{...pair,pause:7},{...pair,reason:3},{...pair,done:1},{...pair,pause:{slot:1}},{drop:1,reason:'test'}]){
      expect(outline.validate(bad)).toBeTruthy();
      expect(parseGoal(bad)).toHaveProperty('error');
    }
    expect(pair.pause).toBe(1);
  });
  it('advertises valid mc_goal examples and returns minimal_legal_example on deferred schema errors', () => {
    const goalTool = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_goal');
    expect(goalTool).toBeDefined();
    expect(goalTool!.description).toContain('add:{text,plan:');
    expect(goalTool!.description).toContain('revise:{slot,expectedRevision,text,plan,reason}');

    const examples = (goalTool!.parameters as Record<string, unknown>).examples as Record<string, unknown>[];
    expect(Array.isArray(examples)).toBe(true);
    expect(examples.length).toBeGreaterThanOrEqual(2);

    const validate = parameterValidator(goalTool!.parameters);
    for (const ex of examples) {
      expect(validate(ex)).toBe(true);
      const parsed = parseGoal(ex);
      expect('error' in parsed).toBe(false);
    }

    const outline = deferToolParameters(goalTool!);
    expect(outline).toBeDefined();
    const bad = outline!.validate({
      operation: 'revise',
      id: 1,
      milestone: 1,
      nextStep: '选择建家地点',
    });
    expect(bad).toBeDefined();
    expect(bad!.failed).toBe(true);
    // The ambiguous top-level form is not a request to create a goal.
    expect(bad!.data.minimal_legal_example).toEqual({});
  });

  it('never suggests creating another project after a malformed hold or update', () => {
    const tool = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_goal')!;
    const outline = deferToolParameters(tool)!;
    for (const operation of ['block','milestone','reopen','pause','anchorSign','resume','done','drop']) {
      const result = outline.validate({ slot:5, [operation]:{reason:'field-private'} })!;
      expect(result.data.executed).toBe(false);
      const example = result.data.minimal_legal_example;
      expect(example).not.toHaveProperty('add');
      expect(parameterValidator(tool.parameters)(example)).toBe(true);
      expect('error' in parseGoal(example)).toBe(false);
      if (['block','milestone','reopen','pause'].includes(operation)) expect(example).toHaveProperty(operation);
    }
  });

  it('shows the matching operation when a revision field is missing or placed at the root', () => {
    const tool = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_goal')!;
    const outline = deferToolParameters(tool)!;
    const change = { slot: 2, text: 'temporary-project-private', plan: [{ do: 'check', judgment: 'observed' }] };
    for (const revise of [change, { ...change, expectedRevision: 21 }]) {
      const result = outline.validate({ revise, reason: 'private-reason' })!;
      expect(result.data).toMatchObject({ executed: false, retryable: false,
        minimal_legal_example: { revise: { reason: expect.any(String), expectedRevision: expect.any(Number) } } });
      expect(result.data.message).toContain('放在 revise 内');
      expect(result.text).not.toMatch(/private-reason|temporary-project-private|"add"/);
      expect(parameterValidator(tool.parameters)(result.data.minimal_legal_example)).toBe(true);
    }
    expect(outline.validate({ revise: { ...change, expectedRevision: 21, reason: 'field check' } })).toBeUndefined();
    expect(outline.validate({ revise: { ...change, expectedRevision: 21 } })).toBeUndefined();
    expect(parseGoal({ revise: { ...change, expectedRevision: 21 } })).toMatchObject({ kind:'revise', reason:expect.any(String) });
    expect(outline.validate({ milestone: { slot: 2 } })!.data.minimal_legal_example).toHaveProperty('milestone');
  });

  it('gives actionable top-level operation hints when parseGoal rejects guessed keys', () => {
    const err = parseGoal({ action: 'update', status: 'active' });
    expect('error' in err).toBe(true);
    if ('error' in err) {
      expect(err.error).toContain('mc_goal 有未知字段: action, status');
      expect(err.error).toContain('add:{text,plan:');
      expect(err.error).toContain('revise:{slot,expectedRevision,text,plan,reason}');
      expect(err.error).toContain('done:');
      expect(err.error).toContain('drop:');
    }
  });

  it('hands off player-proposed crafting and goal commitments to the main loop instead of fast-chatting them away', () => {
    expect(requestsGameAction('kemi 要不你也自己给自己做一个钻石剑吧 用着这个当作一个目标')).toBe(true);
    expect(requestsGameAction('你给自己做一套钻石套装吧')).toBe(true);
    expect(requestsGameAction('先去盖一间小屋当基地')).toBe(true);
    expect(requestsGameAction('craft yourself a diamond sword as a goal')).toBe(true);
    // Reporting an action is still ordinary chat, even when talking to the bot.
    expect(requestsGameAction('哇，挖到钻石啦，厉害，呜')).toBe(false);
    expect(requestsGameAction('可米，我先去盖一间小屋了')).toBe(false);
    expect(requestsGameAction('Cormy, I want to craft a diamond sword today.')).toBe(false);
    expect(requestsGameAction('哈哈今天天气真不错')).toBe(false);
  });

  it('warns on duplicate goal topics, hints blueprint usage for build goals, guides mechanical milestone repair, and emits disclosureSceneHint', async () => {
    const table: GoalTable = { list: [] };
    const stamp = { day: 1, realTime: '2026-12-07T09:00:00+08:00', at: 1_000_000 };

    const add1 = parseGoal({
      add: {
        text: '建雪林小屋',
        kind: 'build',
        target: 'shelter',
        plan: [{ do: '放下工作台', verify: { source: 'inventory', item: 'crafting_table', count: 1 } }],
      },
    });
    expect('error' in add1).toBe(false);
    const msg1 = applyGoal(table, add1 as never, stamp);
    expect(msg1).toContain('mc_blueprint');

    const add2 = parseGoal({
      add: {
        text: '再建一个雪林小屋',
        kind: 'build',
        target: 'shelter',
        plan: [{ do: '搭屋顶', judgment: '确认屋顶封顶' }],
      },
    });
    expect('error' in add2).toBe(false);
    const msg2 = applyGoal(table, add2 as never, stamp);
    expect(msg2).toContain('已挂同类目标');
    expect(msg2).toContain('#1(v1)');

    const badMilestone = parseGoal({ milestone: { slot: 1, step: 1, judgment: '放好了' } }, table);
    expect('error' in badMilestone).toBe(false);
    const mMsg = applyGoal(table, badMilestone as never, stamp);
    expect(mMsg).toContain('判断没登记');
    expect(mMsg).toContain('revise');
    expect(mMsg).toContain('"expectedRevision":1');

    // Live MinecraftWorld disclosureSceneHint switches to 'mc-building' when a build goal is added and back to null when dropped
    const dir = mkdtempSync(join(tmpdir(), 'mc-goal-hint-'));
    tmpDirs.push(dir);
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir });
    const r = methodHarness('1.21.1', () => world);
    harnesses.push(r);
    installWorldIdentity(r.bot);
    r.bot._client.emit('login', { worldName: 'minecraft:overworld' });
    const goalTool = world.tools().find((t) => t.name === 'mc_goal')!;
    expect(world.disclosureSceneHint()).toBeNull();

    await goalTool.handler({ add: { text: '盖前哨站', kind: 'build', target: 'shelter', plan: [{ do: '放蓝图', judgment: '确认蓝图就位' }] } }, { role: 'test', log: r.host.log });
    expect(world.disclosureSceneHint()).toBe('mc-building');
    r.bot._client.emit('respawn', { worldName: 'minecraft:second_world' });
    expect(world.disclosureSceneHint()).toBeNull();
    r.bot._client.emit('respawn', { worldName: 'minecraft:overworld' });
    expect(world.disclosureSceneHint()).toBe('mc-building');

    await goalTool.handler({ drop: 1 }, { role: 'test', log: r.host.log });
    expect(world.disclosureSceneHint()).toBeNull();
  });
});

describe('goal help on the compressed tool menu', () => {
  const tool = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_goal')!;
  it.each(['mc_goal','mymc_goal'])('identifies the failing plan step instead of rewriting valid revision fields (%s)', name => {
    const outline = deferToolParameters({ ...tool, name })!;
    for (const op of ['revise','add']) {
      const base = { text:'private-project', ...(op === 'revise' ? {slot:2,expectedRevision:9} : {}) };
      for (const verify of [{source:'quest.status'}, [{source:'status',field:'task',check:'private-value'}]]) {
        const plan = [{do:'go',judgment:'Arrive'}, {do:'inspect',verify}];
        const bad = outline.validate({[op]:{...base,plan}})!;
        expect(bad.data.executed).toBe(false);
        expect(bad.data.message).toMatch(/第 2 步.*verify.*status.*health.*judgment/);
        expect(bad.data.message).not.toMatch(/放在 revise 内|private-|quest\.status/);
        expect(bad.data.minimal_legal_example).toHaveProperty(op);
        const fixed = { [op]:{ ...base,plan:[plan[0],{do:'inspect',judgment:'Check final receipt'}] } };
        expect(outline.validate(fixed)).toBeFalsy();
        expect(parseGoal(fixed)).toMatchObject({kind:op});
      }
    }
  });

  it.each(['mc_goal','mymc_goal'])('identifies omitted road evidence on the failing step only (%s)',name=>{
    const outline=deferToolParameters({...tool,name})!;
    for (const op of ['add','revise']) for (const array of [false,true]) {
      const check={at:[12345,60,4],to:[12349,60,4],dimension:'minecraft:overworld',is:'cobblestone',minCells:5,walk:true};
      const input=(v:unknown)=>({[op]:{text:'private-project',...(op==='revise'?{slot:1,expectedRevision:4}:{}),
        plan:[{do:'prepare',judgment:'Check first'}, {do:'pave',verify:array?[{source:'inventory',item:'bread',count:1},v]:v}]}});
      const bad=outline.validate(input(check))!;
      expect(bad.data.message).toContain('第 2 步的路面核验缺 source:"path"');
      expect(bad.data.message).not.toMatch(/private-|12345|cobblestone|status/);
      expect(bad.data.minimal_legal_example).toHaveProperty(op);
      expect(outline.validate(input({...check,source:'path'}))).toBeFalsy();
      expect(outline.validate(input({...check,source:'unknown'}))!.data.message).not.toContain('路面核验缺');
      expect(outline.validate(input({at:check.at,is:'cobblestone'}))!.data.message).not.toContain('路面核验缺');
    }
  });

  it.each(['mc_goal','mymc_goal'])('reports equipment slot errors on the original step without implying main-hand use (%s)',name=>{
    const outline=deferToolParameters({...tool,name})!;
    for (const op of ['add','revise']) for (const array of [false,true]) {
      const check={source:'equipment',slot:'main',item:'private-tool'};
      const body={text:'private-project',...(op==='revise'?{slot:1,expectedRevision:4}:{}),
        plan:[{do:'prepare',judgment:'Check first'}, {do:'wear',verify:array?[{source:'inventory',item:'bread',count:1},check]:check}]};
      const input={[op]:body};
      const bad=outline.validate(input)!;
      expect(bad.data.message).toMatch(/第 2 步.*equipment.slot.*head.*offhand.*主手.*judgment/);
      expect(bad.data.message).not.toMatch(/private-|source 仅|health/);
      expect(bad.data.minimal_legal_example).toHaveProperty(op);
      expect(parseGoal(input)).toMatchObject({error:expect.stringMatching(/offhand.*主手.*judgment/s)});
      check.slot='head';check.item='iron_helmet';
      expect(outline.validate(input)).toBeFalsy();
      expect(parseGoal(input)).toMatchObject({kind:op});
    }
  });
  it('distinguishes a loaded project from matching cells and proof of completion',()=>{
    const b=parseGoal({add:{text:'review',plan:[{do:'review',verify:{source:'blueprint',key:'sample'}}]}});
    expect(b).toMatchObject({error:expect.stringMatching(/loaded.*matched.*格数.*竣工/s)});
  });

  it('also corrects an invalid status probe when the wire permits extra fields', () => {
    const bad = parseGoal({add:{text:'test',plan:[{do:'inspect',verify:{source:'status',check:'private-value'}}]}});
    expect(bad).toMatchObject({error:expect.stringMatching(/health.*judgment/s)});
  });

  it('rejects copying read-only completion state into a revision without recording progress', () => {
    const bad = parseGoal({revise:{slot:1,expectedRevision:2,text:'test',
      plan:[{do:'inspect',judgment:'Review',completedAt:1}]}});
    expect(bad).toMatchObject({error:expect.stringMatching(/completedAt.*只读.*milestone/)});
  });

  it('locates misplaced judgment on a plan step even outside schema preflight', () => {
    for (const op of ['add','revise']) {
      const parsed = parseGoal({[op]:{slot:1,text:'sample',expectedRevision:2,judgment:'private-value'}});
      expect(parsed).toMatchObject({error:expect.stringMatching(/plan\[i\].*judgment/)});
    }
  });

  it('keeps required collection fields and the landmark identifier format discoverable', () => {
    const head = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_do')!.description.slice(0,440);
    for (const term of ['harvest:block+at','smelt:input+fuel','grindstone:item','实体不写 at','attack:target','anvil combine/repair:item+with']) expect(head).toContain(term);
    expect(head).toContain('Task ID=acceptance. Await terminal minecraft.task.');
    expect(head).toContain('take:item+count（at、from互斥）或at+all:true');
    for (const term of ['collect:block 勿填 at','tunnel:at[x,y,z]','server_travel:command+at']) expect(head).toContain(term);
    expect(GOAL_PLAN_OUTLINE).toMatch(/evidenceId.*16位小写十六进制/);
  });
});

it('corrects misplaced slot commands without authorizing a resume, a completion or a new project',()=>{
  for(const name of ['mc_goal','mymc_goal']){
    const base=MINECRAFT_TOOL_DECLS.find(t=>t.name==='mc_goal')!;
    const outline=deferToolParameters({...base,name})!;
    for(const bad of [{slot:2,action:'resume'},{action:'resume',slot:2},{operation:'resume',slot:3},{resume:{slot:4}}]){
      const result=outline.validate(bad)!;
      expect(result.data).toMatchObject({executed:false,retryable:false,minimal_legal_example:{}});
      expect(result.data.message).toMatch(/resume.*整数.*原槽.*核实/u);
      expect(result.data.message).not.toMatch(/\d|add|新建/u);
    }
    for (const input of [{slot:2,action:'resume',operation:'done'},{action:'resume',pause:1},{slot:2,action:'not-a-real-op'}]) {
      expect(outline.validate(input)!.data.message).not.toContain('resume');
    }
    expect(outline.validate({resume:2})).toBeUndefined();
    const done=outline.validate({action:'done',slot:3})!;
    expect(done.data.message).toMatch(/done.*整数.*验收/u);
    expect(done.data.minimal_legal_example).toEqual({});
  }
});

it('separates a board read from a player status check on full and deferred menus', () => {
  const declaration = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_goal')!;
  for (const guide of [GOAL_PLAN_OUTLINE, declaration.description]) {
    expect(guide.slice(0, 160)).toMatch(/\{\} lists slots.*(?:no top-level|顶层无) (?:action\/status|status\/action)/);
  }
  expect(GOAL_PLAN_OUTLINE).toContain('verify.source=status');
  expect(GOAL_PLAN_OUTLINE).toContain('source:"path",dimension,at,to,is,minCells');
  expect(GOAL_PLAN_OUTLINE.length).toBeLessThanOrEqual(900);
  for (const name of ['mc_goal', 'mymc_goal']) {
    const outline = deferToolParameters({ ...declaration, name })!;
    expect(outline.validate({})).toBeFalsy();
    expect(outline.validate({status:true})?.data).toMatchObject({executed:false, minimal_legal_example:{}});
  }
});

it('keeps receipt scope and the real milestone input in the deferred goal guide', () => {
  const original = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_goal')!;
  const outline = deferToolParameters({ ...original, description: GOAL_PLAN_OUTLINE })!;
  expect(outline.description).toMatch(/milestone:.*写实测.*evidenceId.*本步地标或转存.*16位小写十六进制/);
  expect(outline.description).not.toContain('仅本步地标的');
  const milestone = { slot: 1, step: 2, judgment: '入箱后箱内增加 32 个圆石', evidenceId: '0123456789abcdef' };
  expect(outline.validate({ milestone })).toBeUndefined();
  expect(outline.validate({ milestone, evidenceId: milestone.evidenceId })).toBeDefined();
});
