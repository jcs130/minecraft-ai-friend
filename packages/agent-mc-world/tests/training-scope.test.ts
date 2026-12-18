import { describe, expect, it } from 'vitest';
import { classifyMinecraftTrace as classify, classifyMinecraftTerminal as terminal, type MinecraftTraceDecision, type ScopeBoundTracePack } from '../src/learning/training-scope.ts';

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
    expect(failed('mc_do',{steps:[{skill:'menu_click',button:'left'}]}, {code:'respawn_pending',outcomeKind:'fail_busy'}))
      .toMatchObject({bucket:'runtime',dependency:'common'});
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

describe('a verified execution is independent from initial tool acceptance', () => {
  const ids = {run:'r', scope:b.scope, source:'body', callId:'call', taskId:'body:1', operationId:'op', decisionId:'d'};
  const submission = {...ids, tool:'mc_do', submitted:true, args:{steps:[{skill:'goto', at:[0,0]}]}, outcomeKind:'ok'};
  const event = {...ids,terminalStatus:'blocked' as const,code:'noSupport'};

  it('separates a generic landing problem, a server rule, an interruption and a runtime outage', () => {
    expect(terminal(submission,event,b)).toMatchObject({
      status:'blocked',decision:{bucket:'common'},failure:{bucket:'common',reason:'execution-code'},
    });
    expect(terminal(submission,{...event,code:'arena.capped'},b)).toMatchObject({
      status:'blocked',decision:{bucket:'common'},failure:{bucket:'pack'},
    });
    expect(terminal(submission,{...event,code:'arena.capped'})).toMatchObject({failure:{bucket:'unknown'}});
    expect(terminal({...submission,tool:'mc_duel'},event,b)).toMatchObject({
      decision:{bucket:'pack'},failure:{bucket:'mixed',layer:'common',dependency:'pack'},
    });
    for (const code of ['inventory-selector-unmatched','container-selector-unmatched','no-loaded-container','container-full','book-not-writable','craft-grid-shortage']) {
      expect(terminal(submission,{...event,code},b)).toMatchObject({failure:{bucket:'common',reason:'execution-code'}});
      expect(terminal({...submission,tool:'mc_duel'},{...event,code},b)).toMatchObject({failure:{bucket:'mixed'}});
    }
    for (const code of ['execution-context-changed','inventory-click-sync','inventory-read-unconfirmed','container-window-changed','container-window-rollback','container-transfer-unconfirmed','NETWORK_ERROR']) {
      expect(terminal(submission,{...event,code},b)).toMatchObject({failure:{bucket:'runtime'}});
    }
    for (const terminalStatus of ['done','partial','cancelled'] as const) {
      const report = terminal(submission,{...event,terminalStatus},b);
      expect(report.status).toBe(terminalStatus);
      expect(report).not.toHaveProperty('failure');
    }
  });

  it('requires a declared pack rule to label an exact cell refusal on a common action',()=>{
    const build = {...submission, args:{steps:[{skill:'build', material:'dirt', at:[1,2,3]}]}};
    const code = 'protection.rule.town_road';
    const rules = {...b, rules:{...b.rules, failureCodes:[code]}};
    expect(terminal(build,{...event,code},rules)).toMatchObject({decision:{bucket:'common'},failure:{bucket:'pack'}});
    expect(terminal(build,{...event,code},b)).toMatchObject({failure:{bucket:'unknown'}});
    expect(terminal(build,{...event,code:'town_road'},rules)).toMatchObject({failure:{bucket:'unknown'}});
  });

  it('requires the exact task, optional IDs in both directions and a verified world', () => {
    for (const key of ['source','taskId','run','callId', 'operationId','decisionId','scope']) {
      for (const value of [undefined,' ','other']) {
        expect(terminal(submission,{...event,[key]:value},b).status).toBe('unverified');
        expect(terminal({...submission,[key]:value},event,b).status).toBe('unverified');
      }
    }
    expect(terminal(submission,event,{...b,scope:'retired'})).toMatchObject({reason:'scope-mismatch'});
    expect(terminal(submission,undefined,b).status).toBe('unverified');
    expect(terminal(submission,{...event,terminalStatus:'accepted' as never},b).status).toBe('unverified');
    expect(terminal({...submission,operationId:undefined},{...event,operationId:undefined},b).status).toBe('blocked');
    expect(terminal({...submission,operationId:''},{...event,operationId:''},b).status).toBe('unverified');
    for (const diff of [{submitted:false},{failed:true},{outcomeKind:'ok_reused'},{outcomeKind:'fail_busy'}]) {
      expect(terminal({...submission,...diff},event,b)).toMatchObject({status:'unverified',reason:'not-submitted'});
    }
  });

  it('does not treat unrecognized codes, quoted dialogue or two code owners as policy evidence', () => {
    for (const code of [undefined, 'failed', 'noSupport: test', ' /duel start', 'arbitrary text']) {
      const result = terminal({...submission,tool:'mc_duel'},{...event,terminalStatus:'failed',code},b);
      expect(result).toMatchObject({status:'failed',failure:{bucket:'unknown',dependency:'pack'}});
      if (code==='arbitrary text') expect(JSON.stringify(result)).not.toContain(code);
    }
    const ambiguous = {...b,rules:{...b.rules,failureCodes:['noSupport']}};
    expect(terminal(submission,event,ambiguous)).toMatchObject({failure:{bucket:'unknown',reason:'invalid-evidence'}});
    expect(terminal({...submission,tool:'retired'},event,b)).toMatchObject({failure:{bucket:'unknown'}});
    expect(terminal({...submission,args:undefined},event,b)).toMatchObject({failure:{bucket:'unknown'}});
  });
});

it('checks command slots after the same single JSON decode as the action parser', () => {
  const body=[{skill:'chat',text:'/duel join'}];
  const args={steps:JSON.stringify(body)};
  expect(failed('mc_do',args)).toEqual(failed('mc_do',{steps:body}));
  expect(failed('mc_do',args).bucket).toBe('mixed');
  expect(classify({tool:'mc_do',args:{steps:JSON.stringify([{skill:'goto',at:[1,2]}])},outcomeKind:'ok'}).bucket).toBe('common');
  for (const steps of ['[',JSON.stringify(args.steps),'{}',null, {skill:'chat',text:'/duel join'}]) {
    expect(failed('mc_do',{steps}).bucket).toBe('unknown');
  }
  expect(failed('mc_do',{explore:{direction:'east'}}).bucket).toBe('common');
  expect(args.steps).toBe(JSON.stringify(body));
});

it('treats missing server suggestions as transport, retaining the command dependency', () => {
  const args = {action:'suggest',command:'/duel test'};
  expect(failed('mc_command',args,{code:'completion_unconfirmed',outcomeKind:'fail_exec'}))
    .toMatchObject({bucket:'runtime',dependency:'pack'});
  expect(failed('mc_command',args).bucket).toBe('mixed');
});

it('treats the native notebook partition check as common without assuming an account switch',()=>{
  expect(failed('mc_memory',{action:'get',id:'unknown'}, {outcomeKind:'fail_precondition',code:'memory_absent_in_scope'}))
    .toMatchObject({bucket:'common',dependency:'common',reason:'generic-gate'});
  expect(failed('mc_memory',{action:'get',id:'unknown'}, {outcomeKind:'fail_exec'}).bucket).toBe('unknown');
});

it('separates shared ticket and analysis handle guards from stale connections in either ruleset',()=>{
  for(const [tool,code] of [['mc_worker','worker_ticket_unavailable'],['mc_analyze','analysis_job_unavailable']]) {
    expect(failed(tool,{}, {outcomeKind:'fail_precondition',code}))
      .toMatchObject({bucket:'common',reason:'generic-gate'});
    expect(failed(tool,{}, {outcomeKind:'fail_precondition',code:'execution-context-changed'}))
      .toMatchObject({bucket:'runtime',dependency:'common'});
  }
  expect(failed('mc_duel',{}, {outcomeKind:'fail_precondition',code:'execution-context-changed'}))
    .toMatchObject({bucket:'runtime',dependency:'pack'});
});
