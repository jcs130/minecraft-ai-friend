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
import { deferToolParameters } from '../src/client/tool-help.ts';
import { parameterValidator } from '../src/contracts/tool-parameters.ts';
import { methodHarness } from './method-harness.ts';

const tmpDirs: string[] = [];
const harnesses: ReturnType<typeof methodHarness>[] = [];

afterEach(() => {
  for (const r of harnesses.splice(0)) r.close();
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('mc_goal usability and player goal-suggestion handoff', () => {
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
