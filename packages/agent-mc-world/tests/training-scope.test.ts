import { describe, expect, it } from 'vitest';
import { classifyMinecraftTrace as classify, type MinecraftTraceDecision, type ScopeBoundTracePack } from '../src/learning/training-scope.ts';

const b:ScopeBoundTracePack = {scope:'scope-a', rules:{
  tools:['mc_duel'],commandRoots:['duel'],failureCodes:['arena.capped'],
  hasRuleReference: (tool, args) => tool==='mc_goal' && args.target==='arena:rank',
}};
const failed=(tool:string, args:unknown, attrs:Partial<MinecraftTraceDecision>={}) =>
  classify({tool,scope:b.scope,args,failed:true,outcomeKind:'fail_schema',...attrs},b);

describe('offline attribution keeps capability and gate independent', () => {
  it('normalizes the wire prefix without treating it as a pack signal',()=>{
    expect(failed('mymc_observe',{rays:[[0,0,200]]}).bucket).toBe('common');
    expect(failed('mymc_duel',{}).bucket).toBe('pack');
    expect(failed('mmymc_do',{}).bucket).toBe('unknown');
  });
  it('distinguishes a shared busy gate from the command that would have run',()=>{
    expect(failed('mc_command',{command:'/duel start'},{code:'body_busy',outcomeKind:'fail_busy'}))
      .toEqual({layer:'common',dependency:'pack',bucket:'mixed',reason:'generic-gate'});
    expect(failed('mc_duel',{}, {code:'arena.capped',outcomeKind:'fail_precondition'}).bucket).toBe('pack');
    expect(failed('mc_do',{steps:[{skill:'command',command:'/duel start'}]}).bucket).toBe('mixed');
    expect(failed('mc_do',{steps:[{skill:'server_travel',command:'/duel warp'}]}).bucket).toBe('mixed');
    expect(failed('mc_do',{steps:[{skill:'server_travel'}]}).bucket).toBe('unknown');
    expect(failed('mc_command',{command:'/duelx start'}).bucket).toBe('unknown');
    expect(failed('mc_chat',{text:'/duel start\n/help'}).bucket).toBe('unknown');
  });
  it('ignores quoted commands, labels and receipts in arbitrary text',()=>{
    const trace=failed('mc_chat',{message:'hello /duel arena:rank',name:'mc_duel',code:'arena.capped'});
    expect(trace.bucket).toBe('common');
    expect(JSON.stringify(trace)).not.toContain('duel');
    expect(failed('mc_tool_help',{tool:'mymc_duel'}).bucket).toBe('mixed');
    expect(failed('mc_goal',{target:'arena:rank'}).bucket).toBe('mixed');
  });
  it('does not infer a binding or credit unknown commands in a multi-step decision',()=>{
    const d={tool:'mc_duel',outcomeKind:'ok',args:{}};
    expect(classify(d).bucket).toBe('unknown');
    expect(classify({...d,scope:'scope-b'},b).bucket).toBe('unknown');
    expect(classify({...d,scope:'scope-a'},b).bucket).toBe('pack');
    expect(failed('mc_do',{steps:[{command:'/duel go'},{command:'/unknown'}]}).bucket).toBe('unknown');
    expect(failed('mc_do',{steps:Array(257).fill({})}).bucket).toBe('unknown');
  });
  it('attributes only real pack refusals to a bound extension',()=>{
    expect(failed('mc_goal',{milestone:{}},{code:'goal.pack.milestone',outcomeKind:'fail_precondition'}).bucket).toBe('pack');
    expect(failed('mc_goal',{milestone:{}},{code:'goal.milestone',outcomeKind:'fail_precondition'}).bucket).toBe('common');
    expect(failed('mc_do',{steps:[]},{code:'extension.admission',outcomeKind:'fail_precondition'}).bucket).toBe('unknown');
    expect(classify({tool:'mc_goal',args:{},code:'goal.pack.done',failed:true}).bucket).toBe('unknown');
  });
  it('quarantines outages, ambiguous rejections and conflicting stamps',()=>{
    expect(failed('mc_do',{}, {outcomeKind:'fail_auth_guard'}).bucket).toBe('runtime');
    expect(failed('mc_duel',{}, {code:'send_failed'}).bucket).toBe('runtime');
    expect(failed('mc_duel',{}, {code:'request_history_unavailable',outcomeKind:'fail_exec'}))
      .toMatchObject({bucket:'runtime',dependency:'pack'});
    expect(failed('mc_duel',{}, {code:'reply_mismatch',outcomeKind:'fail_exec'}))
      .toMatchObject({bucket:'unknown',dependency:'pack'});
    expect(failed('mc_duel',{}, {outcomeKind:'fail_exec'}).bucket).toBe('unknown');
    expect(failed('mc_duel',{}, {outcomeKind:'ok'}).bucket).toBe('unknown');
    expect(failed('mc_command',{command:'/duel'},{code:'not_dispatched'}).bucket).toBe('unknown');
    expect(failed('mc_do',undefined).bucket).toBe('unknown');
    expect(classify({tool:'mc_do',args:{}}).bucket).toBe('unknown');
    expect(classify({tool:'mc_do',args:{},gate:'pack-rule',failed:true}).bucket).toBe('unknown');
  });
});
