import { afterEach, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { actionFeedback } from '../core/action-feedback.ts';
import { installServerChatPolicy } from '../core/server-profiles.ts';

const clean: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (clean.length) clean.pop()!();
});

function fixture() {
  const r = methodHarness('1.21.1');
  clean.push(r.close);
  const w = r.world as any;
  w.bridge.connectionState = { ready:true, phase:'ready', protocolState:'play' };
  const players = {
    Agent: { username:'Agent', uuid:'00000000-0000-4000-8000-000000000001' },
    Alpha: { username:'Alpha', uuid:'00000000-0000-4000-8000-000000000002' },
    Beta: { username:'Beta', uuid:'00000000-0000-4000-8000-000000000003' },
  };
  Object.assign(r.bot, { username:'Agent', players });
  w.hookMessageEvents(r.bot);
  const tool = r.world.tools().find(t=>t.name==='mc_chat')!;
  const start = Date.now(), clock = vi.spyOn(Date,'now').mockReturnValue(start);
  function hear(speaker: 'Alpha'|'Beta', text:string) {
    const message = { toString: () => '<'+speaker+'> '+text };
    r.bot.emit('message',message,'chat',players[speaker].uuid);
    r.bot.emit('chat',speaker,text,'',message);
  }
  async function chat(text:string,extra={}) {
    return await tool.handler({text,...extra},{role:'test',log:r.host.log, callId:'dialogue'}) as any;
  }
  return { ...r, w, hear, chat, at:(seconds:number)=>clock.mockReturnValue(start+seconds*1000) };
}

it('a rejected bystander reply cannot be rephrased with proactive or moved to DM, but a new greeting is fine',async()=>{
  const r=fixture();
  r.hear('Alpha','Beta 你在哪呀');
  const reply = await r.chat('我人在营地，准备先守着。你们聊，我暂时不乱跑。');
  expect(reply.data).toMatchObject({code:'chat.bystander_only_context',retryable:false,sent:false});
  r.at(1);
  for(const extra of [{proactive:true},{proactive:true,to:'Alpha'}]){
    const retried = await r.chat('我在营地呢，先守着。你们聊。',extra);
    expect(retried.meta?.chatRoutingRejection?.reason).toBe('bystander_only_context');
  }
  await r.chat('大家好，谁想一起去探矿？',{proactive:true});
  expect(r.said).toEqual(['大家好，谁想一起去探矿？']);
  r.at(8);
  r.hear('Alpha','@Agent 你在哪里');
  expect((await r.chat('我在营地呢，先守着。你们聊。')).meta.chatDelivery.status).toBe('sent');
});

it('credits a verified remote conversation once, without authorising proactive posts or a different recipient',async()=>{
  const r=fixture();
  r.hear('Alpha','你好呀');
  r.at(2); await r.chat('你好 Alpha，我在山里冒险。');
  r.at(22); r.hear('Alpha','那你现在在干嘛？');
  r.at(26); await r.chat('刚弄到第一把铁镐！');
  r.at(38); r.hear('Alpha','你会讲故事吗？');
  r.at(41);
  expect((await r.chat('Beta，去哪玩？')).failed).toBe(true);
  expect((await r.chat('一起钓鱼吧！',{proactive:true})).failed).toBe(true);
  expect((await r.chat('会呀，想听什么？')).meta.chatDelivery.status).toBe('sent');
  r.at(53);
  expect((await r.chat('还有别的事情吗？')).failed).toBe(true);
  r.hear('Beta','我也在这');
  r.at(56);
  expect((await r.chat('去采点花？')).failed).toBe(true);
  expect(r.said).toHaveLength(3);
});

it('a local pre-wire pacing refusal is final and cannot be recast as a successful transport or retried via proactive',async()=>{
  const r=fixture();
  installServerChatPolicy(r.bot,{chat:{minIntervalMs:5_000}});
  await r.chat('准备吃饭去啦');
  r.at(4);
  const refusal = await r.chat('那你在附近吗？我在补小楼，材料齐了但卡了一格，正头疼呢');
  expect(refusal).toMatchObject({failed:true,data:{code:'CHAT_RATE_LIMITED',terminal:true,retryable:false,sent:false},
    meta:{chatDelivery:{status:'rejected',dispatchStarted:false}}});
  expect(actionFeedback(refusal)).toMatchObject({outcomeKind:'fail_cooldown',terminalNoRetry:true});
  r.at(5);
  expect((await r.chat('小楼材料齐了，就剩一格放不上，正头疼。你在附近不，要不要过来看看？',{proactive:true})).failed).toBe(true);
  expect(r.said).toEqual(['准备吃饭去啦']);
  r.at(15);
  expect((await r.chat('有什么鱼饵推荐吗？')).meta.chatDelivery.status).toBe('sent');
});

it('enforces public burst timing and short-term repetitions even in all-listen mode',async()=>{
  const r=fixture();
  await r.chat('材料齐了，就卡一格放不上，正头疼。你在附近不，要不要过来看看？');
  r.at(2); expect((await r.chat('看见我了吗')).failed).toBe(true);
  r.at(26);
  const same=await r.chat('我在工地呢，材料齐了但卡了一格放不上，正头疼。你在哪，要不要过来看看？');
  expect(same.data).toMatchObject({code:'CHAT_DUPLICATE',terminal:true,sent:false});
  expect(r.said).toHaveLength(1);
});
