import { afterEach, expect, it, vi } from 'vitest';
import { ServerQueryLane, type ServerQueryDefinition } from '../core/server-query.ts';

const definition: ServerQueryDefinition = {
  id: 'pages', description: 'Fixture paged inventory', command: () => '/fixture list', maxReplyParts: 54,
  matchReply: (text, _args, _user, parts = []) => text.startsWith('ROW ')
    ? { partial: true, data: { item: text.slice(4) } }
    : text === `END ${parts.length}` ? { ok: true, data: { items: parts, complete: true } } : null,
};
const setup = (send = vi.fn()) => {
  const terminal = vi.fn(), lane = new ServerQueryLane({ onTerminal: terminal });
  const context = { username: 'alice', generation: 'one', afterSequence: 10, send };
  return { lane, terminal, context };
};
afterEach(() => vi.useRealTimers());

it('bounds multipart Unicode rows and final envelopes by UTF-8 bytes', () => {
  const row = '字'.repeat(12000);
  const r = setup();
  r.lane.call({ query: 'pages' }, [definition], r.context);
  r.lane.receive(`ROW ${row}`, 'one', 'alice', 11);
  r.lane.receive(`ROW ${row}`, 'one', 'alice', 12);
  expect(r.terminal).toHaveBeenCalledTimes(1);
  expect(r.terminal.mock.calls[0][0].data).toMatchObject({ phase: 'cancelled',
    partialReply: { complete: false, parts: [{ item: row }] } });
  expect(r.context.send).toHaveBeenCalledTimes(1);
  const final = setup();
  final.lane.call({ query: 'pages' }, [{ ...definition,
    matchReply: () => ({ ok: true, data: { item: '字'.repeat(24000) } }) }], final.context);
  final.lane.receive('END', 'one', 'alice', 11);
  expect(final.terminal.mock.calls[0][0].data).toMatchObject({ phase: 'cancelled', outcomeUnknown: true });
});

it('collects rows without settling, rejects duplicate/old delivery, then emits a single complete receipt', () => {
  const { lane, terminal, context } = setup();
  const sent = lane.call({ query: 'pages' }, [definition], context);
  expect(lane.receive('ROW sword', 'one', 'alice', 11)).toBe(true);
  expect(lane.receive('ROW duplicate', 'one', 'alice', 11)).toBe(false);
  expect(lane.receive('ROW stale', 'old', 'alice', 12)).toBe(false);
  expect(terminal).not.toHaveBeenCalled();
  expect(lane.call({ requestId: sent.data!.requestId }, [definition], context).data?.phase).toBe('sent');
  expect(lane.receive('END 2', 'one', 'alice', 12)).toBe(false);
  expect(lane.receive('ROW shield', 'one', 'alice', 13)).toBe(true);
  expect(lane.receive('END 2', 'one', 'alice', 14)).toBe(true);
  expect(terminal).toHaveBeenCalledTimes(1);
  expect(terminal.mock.calls[0][0].data).toMatchObject({ phase: 'replied', outcomeUnknown: false,
    reply: { data: { complete: true, items: [{ item: 'sword' }, { item: 'shield' }] } } });
  lane.reset('end');
});

it('reads an oversized merchant-shaped receipt in whole rows without losing the archived data', () => {
  const { lane, terminal, context } = setup();
  const rows = Array.from({ length: 34 }, (_, index) => ({ offerId: `item-${index}`,
    price: index + 2, item: { name: `物品 ${index}`, detail: ('fresh values \\ "' + '甲').repeat(34), unknown: null } }));
  context.send.mockImplementation(() => {
    rows.forEach((row, index) => lane.receive('ROW ' + JSON.stringify(row), 'one', 'alice', 11 + index));
    lane.receive('END 34', 'one', 'alice', 11 + rows.length);
  });
  const parsedDefinition = { ...definition, matchReply: (text: string, _args: readonly string[], _user: string, parts: readonly unknown[] = []) =>
    text.startsWith('ROW ') ? { partial: true, data: JSON.parse(text.slice(4)) } :
      text === `END ${parts.length}` ? { ok: true, data: { balance: 2488, complete: true, items: parts } } : null };
  const first = lane.call({ query: 'pages' }, [parsedDefinition], context);
  const stored = terminal.mock.calls[0][0];
  const receiptId = first.data?.requestId;
  expect(stored.text.length).toBeGreaterThan(23_000);
  expect(first.data).toEqual(stored.data);
  expect(first.data?.reply).toMatchObject({ data: { complete: true, items: rows } });
  const received = [];
  let toolOutput = first;
  let previousOffset = 0;
  for (;;) {
    expect(toolOutput.text.length).toBeLessThanOrEqual(7_000);
    const view = JSON.parse(toolOutput.text.split('\n')[1]);
    expect(view).toMatchObject({ requestId: receiptId, phase: 'replied', goal_completed: false,
      receiptView: { unit: 'items', offset: previousOffset, total: rows.length },
      reply: { data: { balance: 2488, complete: true } } });
    expect(view.receiptView.returned).toBeGreaterThan(0);
    received.push(...view.reply.data.items);
    if (!view.receiptView.hasMore) {
      expect(view).not.toHaveProperty('next_safe_read');
      break;
    }
    expect(view.next_safe_read).toEqual({tool: 'mc_query_receipt', arguments: { requestId: receiptId,
      offset: previousOffset + view.receiptView.returned }});
    previousOffset = view.next_safe_read.arguments.offset;
    toolOutput = lane.readReceipt(view.next_safe_read.arguments);
    expect(toolOutput.data).toEqual(stored.data);
  }
  expect(received).toEqual(rows);
  expect(lane.readReceipt({requestId: receiptId, offset: rows.length})).toMatchObject({ failed: true });
  expect(lane.readReceipt({requestId: receiptId, offset: '2'})).toMatchObject({ failed: true });
  expect(lane.call({requestId: receiptId, offset: 2, query: 'pages'}, [parsedDefinition], context)).toMatchObject({ failed: true });
  expect(context.send).toHaveBeenCalledTimes(1);
});

it('keeps exact JSON available for oversized non-list outcomes and leaves failures honest', () => {
  const { lane, terminal, context } = setup();
  const payload = { details: ('雪🌱' + '\\"').repeat(5_000), stable: null };
  const sent = lane.call({ query: 'pages' }, [{ ...definition, matchReply: () => ({ ok: true, data: payload }) }], context);
  expect(lane.readReceipt({ requestId: sent.data?.requestId, offset: 1 })).toMatchObject({ failed: true });
  expect(lane.receive('END', 'one', 'alice', 11)).toBe(true);
  const stored = terminal.mock.calls[0][0];
  let args: Record<string, unknown> | undefined = { requestId: sent.data?.requestId };
  let received = '';
  while (args) {
    const result = lane.call(args, [definition], context);
    expect(result.text.length).toBeLessThanOrEqual(7_000);
    const view = JSON.parse(result.text.split('\n')[1]);
    expect(view.receiptView).toMatchObject({ unit: 'utf16', offset: received.length });
    expect(view.jsonChunk.length).toBeGreaterThan(0);
    received += view.jsonChunk;
    args = view.next_safe_read?.arguments;
  }
  expect(received).toBe(JSON.stringify(stored.data));
  expect(context.send).toHaveBeenCalledTimes(1);
});

it.each(['timeout', 'cancelled'] as const)('keeps partial evidence explicitly incomplete on %s without retry', phase => {
  vi.useFakeTimers();
  const { lane, terminal, context } = setup();
  lane.call({ query: 'pages' }, [definition], context);
  lane.receive('ROW sword', 'one', 'alice', 11);
  if (phase === 'timeout') vi.advanceTimersByTime(5001); else lane.reset('connection changed');
  expect(terminal.mock.calls[0][0].data).toMatchObject({ phase, outcomeUnknown: true,
    partialReply: { complete: false, parts: [{ item: 'sword' }] } });
  expect(context.send).toHaveBeenCalledTimes(1);
});

it('handles synchronous rows and terminal without accepting later rows or masking a send exception', () => {
  let lane: ServerQueryLane;
  const r = setup(vi.fn(() => { lane.receive('ROW one', 'one', 'alice', 11); lane.receive('END 1', 'one', 'alice', 12);
    expect(lane.receive('ROW late', 'one', 'alice', 13)).toBe(false); }));
  lane = r.lane;
  expect(lane.call({ query: 'pages' }, [definition], r.context).data).toMatchObject({ phase: 'replied', reply: { data: { items: [{ item: 'one' }] } } });
  lane.reset('again');
  r.context.send.mockImplementation(() => { lane.receive('ROW partial', 'one', 'alice', 11); throw Error('transport'); });
  expect(lane.call({ query: 'pages' }, [definition], r.context).data).toMatchObject({ phase: 'send_failed', outcomeUnknown: true });
});

it('bounds both row count and aggregate size and never accepts partial rows without opt-in', () => {
  for (const [maxReplyParts, row] of [[1, 'small'], [54, 'x'.repeat(40000)]] as const) {
    const { lane, terminal, context } = setup();
    lane.call({ query: 'pages' }, [{ ...definition, maxReplyParts }], context);
    lane.receive(`ROW ${row}`, 'one', 'alice', 11); lane.receive(`ROW ${row}`, 'one', 'alice', 12);
    expect(terminal.mock.calls[0][0].data).toMatchObject({ phase: 'cancelled', outcomeUnknown: true, partialReply: { complete: false } });
  }
  const { lane, terminal, context } = setup();
  lane.call({ query: 'pages' }, [{ ...definition, maxReplyParts: undefined }], context);
  expect(lane.receive('ROW ignored', 'one', 'alice', 11)).toBe(false);
  expect(terminal).not.toHaveBeenCalled(); lane.reset('end');
});

it('pages a single projected result including its echo, without modifying SDK data or accepting projected claims', async () => {
  const { lane, terminal, context } = setup();
  const native = { countV1: 7, note: '原文🌱'.repeat(1850), nested: { user: 'countV1' } };
  const presentReply = vi.fn((reply: {data?: unknown}) => {
    const cloned = reply.data as typeof native;
    cloned.nested.user = 'only the view';
    return { text: 'Display counter 7', data: { longerCounterName: cloned.countV1, note: cloned.note, nested: cloned.nested },
      requestId: 'spoof', goal_completed: true, ok: false, textTruncated: true };
  });
  const def = { ...definition, presentReply, matchReply: () => ({ok: true, data: native}) };
  const waiting = lane.callAndWait({query:'pages'}, [def], context);
  expect(lane.receive('RAW countV1 ' + 'x'.repeat(3000), 'one', 'alice', 11)).toBe(true);
  const sent = await waiting;
  const archived = terminal.mock.calls[0][0];
  const requestId = sent.data!.requestId;
  expect(archived.data.reply.data).toEqual(native);
  expect(archived.data.reply.text).toContain('RAW countV1');
  expect(archived.text).toContain('longerCounterName');
  let result = sent;
  let combined = '';
  // Ensure the displayed view is large enough to require pagination.
  for (let i=0;i<10;i++) {
    const page = JSON.parse(result.text.split('\n')[1]);
    expect(result.data).toEqual(archived.data);
    expect(page.receiptView).toMatchObject({unit:'utf16',offset:combined.length});
    expect(page.receiptView.note).toContain('display JSON');
    expect(page.requestId).toBe(requestId);
    expect(page.jsonChunk).not.toMatch(/[\uD800-\uDBFF]$/u);
    combined+=page.jsonChunk;
    if(!page.next_safe_read)break;
    result=lane.readReceipt(page.next_safe_read.arguments);
  }
  expect(JSON.parse(combined)).toMatchObject({requestId,goal_completed:false,reply:{
    ok:true,textTruncated:false,text:'Display counter 7',data:{longerCounterName:7,note:native.note,nested:{user:'only the view'}}}});
  expect(archived.text.split('\n')[1]).toBe(combined);
  expect(lane.readReceipt({requestId}).text).toBe(sent.text);
  expect(presentReply).toHaveBeenCalledOnce();
  expect(context.send).toHaveBeenCalledOnce();
});

it('decides whether to paginate on the projected length and preserves negative results', () => {
  for(const ok of [true,false]){
    const {lane,context}=setup();
    const presentReply=vi.fn(()=>({text:'view',data:{summary:true}}));
    const payload={source:'x'.repeat(8000)};
    const sent=lane.call({query:'pages'}, [{...definition, presentReply,matchReply:()=>({ok,data:payload})}],context);
    expect(lane.receive('RESULT','one','alice',11)).toBe(true);
    const result=lane.readReceipt({requestId:sent.data!.requestId});
    expect(result.data?.reply).toMatchObject({ok,data:payload});
    expect(result.failed===true).toBe(!ok);
    expect(presentReply).toHaveBeenCalledTimes(Number(ok));
    const parsed=JSON.parse(result.text.split('\n')[1]);
    expect(parsed.reply.data).toEqual(ok?{summary:true}:payload);
    expect(parsed.next_safe_read).toBeUndefined();
  }
});

it('keeps the original on broken or unbounded presentation and still settles every waiter',async()=>{
  for(const mode of ['throw','cyclic','oversize']){
    const {lane,context,terminal}=setup();
    const presentReply=()=>{
      if(mode==='throw')throw new Error('mock display');
      const data:Record<string,unknown>={};
      if(mode==='cyclic')data.loop=data;
      return {text:'x'.repeat(mode==='oversize'?70000:1),data};
    };
    const waiting=lane.callAndWait({query:'pages'},[{...definition,presentReply,matchReply:()=>({ok:true,data:{n:2}})}],context);
    expect(lane.receive('SOURCE','one','alice',11)).toBe(true);
    const outcome=await waiting;
    expect(JSON.parse(outcome.text.split('\n')[1])).toEqual(outcome.data);
    expect(outcome.data?.reply).toMatchObject({text:'SOURCE',ok:true,data:{n:2}});
    expect(terminal).toHaveBeenCalledOnce();
  }
});

it('preserves the raw receipt but shows a single exact JSON payload in model text',()=>{
  for(const prefix of ['', 'SAMPLE_STATE ']){
    const {lane,context,terminal}=setup();
    const data={ok:true,items:[{id:'stone',count:3}],memo:'real evidence '.repeat(180)};
    const encoded=JSON.stringify(data), raw=prefix+encoded;
    const sent=lane.call({query:'pages'}, [{...definition,matchReply:()=>({ok:true,data})}],context);
    expect(lane.receive(raw,'one','alice',11)).toBe(true);
    const view=lane.readReceipt({requestId:sent.data!.requestId});
    const again=lane.readReceipt({requestId:sent.data!.requestId});
    const shown=JSON.parse(view.text.split('\n')[1]);
    expect(shown.reply.textPrefix+JSON.stringify(shown.reply.data)).toBe(raw);
    expect(shown.reply.text).toContain('reply.data');
    expect(view.text.length).toBeLessThan(raw.length+900);
    expect(again.text).toEqual(view.text);
    expect(context.send).toHaveBeenCalledOnce();
    expect(view.data!.reply).toEqual(terminal.mock.calls[0][0].data.reply);
    expect(view.data!.reply).toMatchObject({text:raw,data});
    expect(view.data!.reply).not.toHaveProperty('textPrefix');
    expect(shown.requestId).toBe(sent.data!.requestId);
    expect(shown.goal_completed).toBe(false);
  }
});

it('keeps independent text, extra facts, transformed data, negative and custom replies unchanged',()=>{
  const data={memo:'abc'.repeat(88)};
  const encoded=JSON.stringify(data);
  for(const [raw,ok,project] of [
    [encoded,false,false], [encoded,true,true], ['EXTRA note '+encoded,true,false],
    [encoded+' additional status',true,false], ['STATUS '+JSON.stringify({...data,status:2}),true,false],
  ] as const){
    const {lane,context}=setup();
    const sent=lane.call({query:'pages'}, [{...definition,matchReply:()=>({ok,data}),
      ...(project?{presentReply:()=>undefined}:{})}],context);
    lane.receive(raw,'one','alice',11);
    const view=lane.readReceipt({requestId:sent.data!.requestId});
    expect(JSON.parse(view.text.split('\n')[1]).reply).toEqual(view.data!.reply);
  }
});

it.each(['absent','identity','projected','different','metadata','failure','clipped'] as const)(
  'composes opt-in echo folding with a detached server view (%s)',mode=>{
    const {lane,context,terminal}=setup();
    const data={rows:[{count:7}],notes:'unmodified receipt '.repeat(15),legacy:true};
    const encoded=JSON.stringify(data),raw='SAMPLE_STATE '+encoded+(mode==='clipped'?'x'.repeat(16000):'');
    const projected={rows:data.rows,notes:data.notes,current:true};
    const presentReply=vi.fn(()=>{
      if(mode==='absent')return;
      if(mode==='identity'||mode==='failure')return {text:raw,data};
      if(mode==='different')return {text:raw,data:projected};
      if(mode==='metadata')return {text:raw+' details',data};
      return {text:'SAMPLE_STATE '+JSON.stringify(projected),data:projected};
    });
    const def:ServerQueryDefinition={...definition,foldProjectedEcho:true,presentReply,matchReply:()=>({ok:mode!=='failure',data})};
    const sent=lane.call({query:'pages'},[def],context);
    expect(lane.receive(raw,'one','alice',11)).toBe(true);
    const view=lane.readReceipt({requestId:sent.data!.requestId});
    const {reply}=JSON.parse(view.text.split('\n')[1]);
    expect(view.data!.reply).toMatchObject({data,ok:mode!=='failure'});
    if(mode!=='clipped')expect(view.data!.reply).toMatchObject({text:raw});
    expect(terminal.mock.calls[0][0].data.reply).toEqual(view.data!.reply);
    if (mode==='identity'||mode==='absent'||mode==='projected'){
      expect(reply.text).toBe('SAMPLE_STATE [same JSON as reply.data]');
      expect(reply.textPrefix+JSON.stringify(reply.data)).toBe(mode==='projected'?'SAMPLE_STATE '+JSON.stringify(projected):raw);
    }else{
      expect(reply.textPrefix).toBeUndefined();
      if(mode==='clipped')expect(reply.textTruncated).toBe(true);
      else expect(reply.text).toEqual(raw+(mode==='metadata'?' details':''));
    }
    expect(lane.readReceipt({requestId:sent.data!.requestId}).text).toEqual(view.text);
    expect(presentReply).toHaveBeenCalledTimes(mode==='failure'?0:1);
    expect(context.send).toHaveBeenCalledOnce();
  });
