import { describe, expect, it } from 'vitest';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { parseGoal } from '../core/goal-board.ts';
import { requestsGameAction } from '../core/game-chat-lane.ts';
import { deferToolParameters } from '../src/client/tool-help.ts';
import { parameterValidator } from '../src/contracts/tool-parameters.ts';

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
    expect(bad!.data.minimal_legal_example).toEqual(examples[0]);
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
});
