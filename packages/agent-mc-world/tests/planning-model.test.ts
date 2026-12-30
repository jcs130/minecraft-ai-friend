import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMinecraftPlanner } from '../src/client/planning-model.ts';
import type { MinecraftPlanningRequest } from '../src/contracts/planning.ts';

const input:MinecraftPlanningRequest={trigger:'complex-goal',position:[2,64,3],attempts:[]};
const advice={next:'检查',verify:'走通',alternative:'找新路线'};
const valid=(model:string,payload:unknown=advice)=>Response.json({
  status:'completed',model,output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(payload)}]}],
  usage:{input_tokens:320,input_tokens_details:{cached_tokens:160},output_tokens:45}
});
const alternate={model:'standby'};
const options={url:'https://example.invalid/v1/responses',model:'primary',alternate,reasoningEffort:'low'};
const signal=new AbortController().signal;
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe('opt-in Responses planner',()=>{
  it('bills the observed model, with no chat history, tools, credentials in the prompt or storage',async()=>{
    const send=vi.fn().mockResolvedValueOnce(valid('primary'));
    vi.stubGlobal('fetch',send);
    const onUsage=vi.fn(), onResult=vi.fn();
    const plan=createMinecraftPlanner({...options,apiKey:'synthetic-value',onUsage,onResult});
    expect(await plan(input,signal)).toEqual(advice);
    const wire=send.mock.calls[0]![1];
    expect(wire.redirect).toBe('error');
    expect(wire.body).not.toContain('synthetic-value');
    const req=JSON.parse(wire.body);
    expect(req).toMatchObject({store:false,stream:false,max_output_tokens:768,model:'primary',reasoning:{effort:'low'}});
    expect(req.tools).toBeUndefined();
    expect(req.input).toHaveLength(2);
    expect(send).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({cacheMissTokens:160}),{model:'primary',trigger:'complex-goal'});
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({model:'primary',status:'ok'}));
  });
  it('keeps internal goal slots and receipt ids out of both model prompts, without altering local identity',async()=>{
    const send=vi.fn()
      .mockResolvedValueOnce(new Response(null,{status:429}))
      .mockResolvedValueOnce(valid('standby'));
    vi.stubGlobal('fetch',send);
    const sample={
      ...input,trigger:'repeated-block' as const,
      goal:{slot:3,revision:92874,description:'仅查看报价',pending:['核对结果'],checks:['价格未变'],
        progress:{current:0,total:1,privateNote:'extra-field'}},
      attempts:[{id:79864,skill:'use',blocked:'实体 18 是 player',code:'not-open',trace:'extra-field'}],
      sampledStock:[['paper',4] as [string,number]],privateNote:'extra-field'
    };
    const before=JSON.stringify(sample);
    await expect(createMinecraftPlanner(options)(sample,signal)).resolves.toEqual(advice);
    expect(JSON.stringify(sample)).toBe(before);
    expect(send).toHaveBeenCalledTimes(2);
    for(const [,wire] of send.mock.calls){
      const text=JSON.parse(wire.body).input[1].content[0].text;
      const json=JSON.parse(text.split('\n')[0].slice('现场数据：'.length));
      expect(json).toEqual({
        trigger:'repeated-block',position:[2,64,3],
        goal:{description:'仅查看报价',pending:['核对结果'],checks:['价格未变'],progress:{current:0,total:1}},
        attempts:[{skill:'use',blocked:'实体 18 是 player',code:'not-open'}],
        sampledStock:[['paper',4]]
      });
      expect(wire.body).not.toMatch(/extra-field|92874|79864/);
    }
  });
  it('backs off on quota exhaustion and recovers the primary automatically',async()=>{
    vi.useFakeTimers({toFake:['Date']});
    const send=vi.fn().mockResolvedValueOnce(new Response(null,{status:429}))
      .mockResolvedValueOnce(valid('standby')).mockResolvedValueOnce(valid('standby')).mockResolvedValueOnce(valid('primary'));
    vi.stubGlobal('fetch',send);
    const plan=createMinecraftPlanner(options);
    await plan(input,signal);
    await plan(input,signal);
    vi.setSystemTime(Date.now()+3600001);
    await plan(input,signal);
    expect(send.mock.calls.map(([,x])=>JSON.parse(x.body).model)).toEqual(['primary','standby','standby','primary']);
  });
  it.each([401,400,408])('does not replay %i to another provider',async status=>{
    const send=vi.fn().mockResolvedValueOnce(new Response(null,{status}));
    vi.stubGlobal('fetch',send);
    const plan=createMinecraftPlanner(options);
    await expect(plan(input,signal)).rejects.toThrow();
    await expect(plan(input,signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
  it('prevents fallback on an ambiguous timeout or malformed output',async()=>{
    const send=vi.fn().mockRejectedValueOnce(new DOMException('timeout','TimeoutError'))
      .mockResolvedValueOnce(valid('primary',[advice])).mockResolvedValueOnce(valid('wrong'));
    vi.stubGlobal('fetch',send);
    const onUsage=vi.fn();
    for (let i=0;i<3;i++) await expect(createMinecraftPlanner({...options,onUsage})(input,signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
    expect(onUsage.mock.calls.at(-1)?.[1].model).toBe('wrong');
  });
  it('counts failures against both independent rolling caps',async()=>{
    vi.useFakeTimers({toFake:['Date']});
    const send=vi.fn().mockResolvedValueOnce(new Response(null,{status:503})).mockResolvedValueOnce(valid('primary'));
    vi.stubGlobal('fetch',send);
    const plan=createMinecraftPlanner({...options,maxPerHour:1,maxPerDay:2});
    await expect(plan(input,signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now()+3600001);
    await expect(plan(input,signal)).resolves.toEqual(advice);
    vi.setSystemTime(Date.now()+3600001);
    await expect(plan(input,signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('validates before sending and respects caller cancellation',async()=>{
    const send=vi.fn();vi.stubGlobal('fetch',send);
    expect(()=>createMinecraftPlanner({...options,maxPerHour:-2})).toThrow();
    expect(()=>createMinecraftPlanner({...options,url:'http://user:pass@example.invalid'})).toThrow();
    const plan=createMinecraftPlanner(options);
    await expect(plan({...input,attempts:[{skill:'use',blocked:'x'.repeat(4000)}]},signal)).rejects.toThrow();
    await expect(plan(input,AbortSignal.abort())).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
