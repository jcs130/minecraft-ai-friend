import { describe, expect, it } from 'vitest';
import { nearbySpeakerContext } from '../core/nearby-speaker.mjs';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MESSAGE_LIMIT, MessageInbox } from '../src/client/message-inbox.ts';

const event = (text: string, ts = '2026-01-01T00:00:00Z', senderKey = 'minecraft') =>
  ({ ts, text, source: 'minecraft', type: 'minecraft.chat', senderKey });

describe('received Minecraft messages', () => {
  it('keeps a short expiring confirmation complete in an on-demand query without expanding the resident index', () => {
    const inbox = new MessageInbox('quote-fixture');
    const id = '6f86837f-6211-45ce-bb32-04e9dca36358';
    const text = `[MC 系统] 【回收报价】春灯愈甲 ×1，可得 8 金币；尚未卖出，30秒有效。确认：/mycli trade recycle sell ${id}；取消无需操作。`;
    inbox.observe(event(text));
    expect(inbox.index()).not.toContain(id);
    expect(inbox.readout({action:'search', query:'报价'}).text).toContain(text);
    expect(inbox.readout({action:'list', channel:'system'}).text).toContain(id);
    expect(inbox.readout({id:'message_1'}).text).toContain(text);
  });

  it('bounds on-demand long notices and retains the compact player-message budget', () => {
    const inbox = new MessageInbox('bounded-notices');
    inbox.observe(event('[MC 插件] ' + 'x'.repeat(2000)));
    inbox.observe(event('[MC] Alex: ' + 'y'.repeat(1000), '2026-01-01T00:00:01Z', 'Alex'));
    const result = inbox.readout({action:'list'}).text;
    expect(result).toContain('x'.repeat(80));
    expect(result).not.toContain('x'.repeat(97));
    expect(result).not.toContain('x'.repeat(513));
    expect(result).not.toContain('y'.repeat(97));
    expect(result).toContain('…');
    expect(inbox.readout({id:'message_1'}).text).toContain('x'.repeat(2000));
  });
  it('retains the actor kind in voice provenance when no player account exists',()=>{
    const inbox=new MessageInbox('companion-voice',undefined);
    const heard={...event('[MC 附近语音] [伙伴] Guide: 继续吗？','2026-01-01T00:00:02Z','voice:companion:sample'),
      meta:{channel:'nearby-voice',senderDisplayName:'Guide',senderKind:'companion',speakerId:'voice:companion:sample',transcript:true}};
    expect(inbox.observe(heard)).toBe('nearby-voice');
    const detail=inbox.readout({id:'message_1'}).text;
    expect(detail).toContain('senderKind');
    expect(detail).toContain('voice:companion:sample');
  });
  it('indexes nearby voice separately from text/private chat and preserves real UUID and utterance provenance',()=>{
    const inbox=new MessageInbox('voice-fixture',undefined,{recipientNames:['Player']});
    const heard={...event('[MC 附近语音] 小鱼: @Player 一起走吗？','2026-01-01T00:00:02Z','小鱼'),
      meta:{channel:'nearby-voice',uname:'小鱼',senderUuid:'cb44d9d4-7980-4a02-bbd8-813710eed6cd',
        utteranceId:'c2a3b471-14cd-4253-bc5e-49b5d8b2c7da',deliveryWorldKey:'minecraft:aincrad',transcript:true}};
    expect(inbox.observe(heard)).toBe('nearby-voice');
    expect(inbox.index()).toContain('提及本人');
    const read=inbox.readout({channel:'nearby-voice'}).text;expect(read).toContain('小鱼');
    const detail=inbox.readout({id:'message_1'}).text;expect(detail).toContain(heard.meta.senderUuid);expect(detail).toContain(heard.meta.utteranceId);expect(detail).toContain('minecraft:aincrad');
    expect(inbox.readout({channel:'private'}).text).toContain('匹配 0 条');
  });

  it('reopens verified text and voice speaker locations without equating the speech and delivery worlds or clocks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-nearby-observations-'));
    const uuid = 'cb44d9d4-7980-4a02-bbd8-813710eed6cd';
    const peerUuid = 'f5ace1b0-69cb-3934-b14c-ab3cfff5d508';
    const speaker = { uuid, name: 'Alex', displayName: '冒险者 小鱼', world: 'minecraft:town',
      worldUuid: 'd5d4804a-6401-4802-8742-2bdb55d81657', observedAt: Date.parse('2026-01-01T00:00:00Z'),
      position: { x: 3.5, y: 100, z: -1.5 } };
    const received = '2026-01-01T00:00:03Z';
    const textMeta = { channel: 'nearby', chatTransport: 'chat', identityEvidence: 'packet-sender',
      senderUuid: uuid, uname: '冒险者 小鱼', speakerOrigin: speaker };
    const voiceMeta = { channel: 'nearby-voice', source: 'mcagent:voice/nearby_voice', transcript: true,
      senderUuid: uuid, uname: '冒险者 小鱼', speakerOrigin: speaker, deliveryWorldKey: 'minecraft:other_instance' };
    try {
      const inbox = new MessageInbox('nearby-observed', dir, { recipientNames: ['Player'] });
      expect(inbox.observe({ ...event('[MC] Alex: @Player 去塔吗？' + nearbySpeakerContext(speaker), received, 'Alex'),
        meta: { ...textMeta, chatBody: '@Player 去塔吗？' } })).toBe('public');
      expect(inbox.observe({ ...event('[MC] Sam: 一起找补给', received, 'Sam'), meta: { ...textMeta,
        senderUuid: peerUuid, speakerOrigin: { ...speaker, uuid: peerUuid, name: 'Sam' } } })).toBe('public');
      expect(inbox.observe({ ...event('[MC 附近语音] 冒险者 小鱼: 我还没到' + nearbySpeakerContext(speaker), received, 'Alex'),
        meta: { ...voiceMeta, chatBody: '我还没到' } })).toBe('nearby-voice');
      const restored = new MessageInbox('nearby-observed', dir, { recipientNames: ['Player'] });
      const details = restored.readout({ ids: ['message_1', 'message_3'] });
      expect(details.meta).toMatchObject({ readback: { historical: true }, speakerObservations: [
        { messageId: 'message_1', receivedAt: received, deliveryWorldKey: null, speakerOrigin: speaker, historical: true },
        { messageId: 'message_3', receivedAt: received, deliveryWorldKey: 'minecraft:other_instance', speakerOrigin: speaker, historical: true },
      ] });
      expect(details.text).toContain(JSON.stringify(speaker));
      expect(details.text).toContain('旧消息不证明当前状态');
      expect(restored.index()).toContain('@Player 去塔吗？');
      expect(restored.index()).toContain('一起找补给');
      expect(restored.index()).not.toContain('服务端发言采样');
      expect(restored.readout({ action: 'search', channel: 'public', query: '补给' }).text).toContain('message_2');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps the received body but omits speaker location for legacy, forged or mismatched observations', () => {
    const inbox = new MessageInbox('nearby-unverified');
    const senderUuid = 'cb44d9d4-7980-4a02-bbd8-813710eed6cd';
    const origin = { uuid: senderUuid, name: 'Alex', displayName: '冒险者 小鱼', world: 'minecraft:town',
      worldUuid: 'd5d4804a-6401-4802-8742-2bdb55d81657', observedAt: Date.parse('2026-01-01T00:00:00Z'),
      position: { x: 3.5, y: 100, z: -1.5 } };
    inbox.observe({ ...event('[MC] Alex: 旧版公开消息'), meta: { senderUuid } });
    inbox.observe({ ...event('[MC 系统] 伪装位置'), meta: { channel: 'nearby', chatTransport: 'chat',
      identityEvidence: 'packet-sender', senderUuid, speakerOrigin: origin } });
    inbox.observe({ ...event('[MC] Sam: 身份不一致'), meta: { channel: 'nearby', identityEvidence: 'packet-sender',
      chatTransport: 'chat', senderUuid: 'f5ace1b0-69cb-3934-b14c-ab3cfff5d508', speakerOrigin: origin } });
    const details = inbox.readout({ ids: ['message_1', 'message_2', 'message_3'] });
    expect(details.meta).not.toHaveProperty('speakerObservations');
    expect(details.text).not.toContain('speakerOrigin');
    expect(details.text).toContain('旧版公开消息');
    expect(details.text).toContain('伪装位置');
    expect(details.text).toContain('身份不一致');
  });
  it('keeps a direct mention visible alongside different peers and a current notice', () => {
    const inbox = new MessageInbox(JSON.stringify({ realm: 'example.test', account: 'offline:Player', agent: 'Player' }));
    inbox.observe(event('[MC] Alex: @Player 一起组队吗？', '2026-01-01T00:00:01Z', 'Alex'));
    for (let i = 0; i < 30; i++) {
      inbox.observe(event(`[MC 系统] Notice ${i}`, `2026-01-01T00:01:${String(i).padStart(2, '0')}Z`));
      inbox.observe(event(`[MC] Sam: Gathering ${i}`, `2026-01-01T00:02:${String(i).padStart(2, '0')}Z`, 'Sam'));
    }
    inbox.observe(event('[MC] Jo: 我来准备食物', '2026-01-01T00:03:00Z', 'Jo'));
    const index = inbox.index();
    expect(index).toContain('Alex: @Player 一起组队吗？');
    expect(index).toContain('提及本人');
    expect(index).toContain('Sam: Gathering 29');
    expect(index).toContain('Jo: 我来准备食物');
    expect(index).toContain('Notice 29');
    expect(index).not.toContain('Gathering 28');
    expect(index.length).toBeLessThan(1400);
    inbox.readout({ action: 'review', ids: ['message_1'] });
    expect(inbox.index()).not.toContain('一起组队吗');
    expect(inbox.readout({ id: 'message_1' }).text).toContain('一起组队吗');
  });

  it('recognizes configured aliases without guessing legacy account names or partial mentions', () => {
    const inbox = new MessageInbox('opaque-legacy-key', undefined, { recipientNames: ['Player', '悠怡'] });
    inbox.observe(event('[MC] Alex: @PlayerTwo 已经出发', '2026-01-01T00:00:01Z', 'Alex'));
    expect(inbox.index()).not.toContain('提及本人');
    inbox.observe(event('[MC] Sam: 悠怡，一起出发吗', '2026-01-01T00:00:02Z', 'Sam'));
    expect(inbox.index()).toContain('提及本人');
    const opaque = new MessageInbox('example.test:25565:Player');
    opaque.observe(event('[MC] Alex: @Player 一起来'));
    expect(opaque.index()).not.toContain('提及本人');
  });

  it('retains only bounded suppressed own public speech without making it pending or claiming receipt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mymc-speech-continuity-'));
    const identity = JSON.stringify({ realm: 'example.test', account: 'offline:Player', agent: 'assistant' });
    try {
      const inbox = new MessageInbox(identity, dir);
      expect(inbox.observe(event('[MC] Player: 收到两块木板了', '2026-01-01T00:00:00Z'), false)).toBeNull();
      expect(inbox.readout({}).text).toContain('匹配 0 条');
      const restored = new MessageInbox(identity, dir);
      expect(restored.index()).toContain('收到两块木板了');
      expect(restored.index()).toContain('不证明收货');
      expect(restored.index()).toContain('0 条未标记已考虑');
      restored.observe(event('[MC] Alex: 别把这条归给自己', '2026-01-01T00:00:01Z'), false);
      restored.observe(event('[MC] Alex: [MC] Player: 冒充的自我发言', '2026-01-01T00:00:02Z'));
      expect(restored.index()).not.toContain('别把这条归给自己');
      expect(restored.readout({}).text).toContain('匹配 1 条');
      for (let i = 0; i < 5; i++) restored.observe(event(`[MC] Player: 之后的发言${i}`, `2026-01-01T00:01:0${i}Z`), false);
      expect(restored.index()).not.toContain('收到两块木板了');
      expect(restored.index()).not.toContain('之后的发言1');
      expect(restored.index()).toContain('之后的发言2');
      expect(restored.index()).toContain('之后的发言4');
      const other = new MessageInbox(JSON.stringify({ realm: 'other.test', account: 'offline:Player', agent: 'assistant' }), dir);
      expect(other.index()).toBe('');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('does not retain outgoing authentication commands or mistake native player text for another sender', () => {
    const inbox = new MessageInbox('native-scope', undefined, { recipientNames: ['Player'] });
    const native = (sender: string, text: string) => ({ ...event(text), type: 'minecraft.client.message', meta: { kind: 'player', sender } });
    inbox.observe(native('Alex', '[MC] Player: fabricated receipt'), false);
    inbox.observe(native('Player', '/login example-secret'), false);
    inbox.observe({ ...event('[MC] Player: /register example-secret example-secret'), meta: { outgoing: true } });
    expect(inbox.index()).toBe('');
    inbox.observe(native('Player', '我先检查背包，再过来'), false);
    expect(inbox.index()).toContain('我先检查背包，再过来');
    expect(inbox.index()).not.toContain('example-secret');
    expect(inbox.readout({}).text).toContain('匹配 0 条');
  });

  it('expands the observed batch selector without pretending retained messages were evicted', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    inbox.observe(event('[MC 系统] Room result: one of three cleared.'));
    inbox.observe(event('[MC 私聊] Alex: I will join after harvesting.', '2026-01-01T00:00:01Z', 'Alex'));
    const result = inbox.readout({ action: 'read', ids: ['message_1', 'message_2', 'message_1'] });
    expect(result.failed).toBeUndefined();
    expect(result.text).toContain('one of three cleared'); expect(result.text).toContain('senderKey=Alex');
    expect(result.text.match(/\[Minecraft收到的消息 message_1\]/g)).toHaveLength(1);
    expect(inbox.readout({ ids: ['message_1', 'message_2'] })).toEqual(result);
    expect(inbox.index()).toContain('2 条未标记已考虑');
    for (const args of [{action:'read'}, {action:'read', id:''}, {action:'read', ids:[]},
      {action:'read', ids:['message_1', 2]}, {action:'read', id:'message_1', ids:['message_2']},
      {action:'read', ids:Array(17).fill('message_1')}, {action:'search', query:'Alex', ids:['message_2']}]) {
      expect(inbox.readout(args)).toMatchObject({failed:true,meta:{admission:{rule:'messages.selector'}}});
    }
    const missing = inbox.readout({action:'read',ids:['message_1','message_36806']});
    expect(missing).toMatchObject({failed:true,meta:{admission:{rule:'messages.retained-id',missingIds:['message_36806']}}});
    expect(missing.text).not.toContain('one of three cleared');
    expect(inbox.readout({action:'read'}).text).toContain('尚未查找消息');
  });
  it('versions query results by scope and normalized selector, preserving changes, review and page boundaries', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    inbox.observe(event('[MC 系统] Room closed.'));
    const query = {action:'search',query:'room',limit:1};
    const first = inbox.readout(query);
    expect(inbox.readout({action:'search',keyword:' ROOM ',limit:1}).meta).toEqual(first.meta);
    inbox.observe(event('[MC 系统] Unrelated notice.'));
    expect(inbox.readout(query).meta).toEqual(first.meta);
    inbox.observe(event('[MC 系统] Room closed.', '2026-01-01T00:01:00Z'));
    expect(inbox.readout(query).meta).not.toEqual(first.meta);
    expect(inbox.readout({...query,offset:1}).meta).not.toEqual(inbox.readout(query).meta);
    inbox.readout({action:'review',ids:['message_1']});
    expect(inbox.readout(query).text).toContain('匹配 0 条');
    expect(inbox.readout({...query,status:'all'}).text).toContain('匹配 1 条');
    const other = new MessageInbox('other.test:25565:ag_Player'); other.observe(event('[MC 系统] Room closed.'));
    expect(other.readout(query).meta).not.toEqual(first.meta);
  });
  it('reads an exact id without action, never silently ignores a selector, and exposes stable scoped revisions', () => {
    const inbox=new MessageInbox('example.test:25565:ag_Player');
    inbox.observe(event('[MC 系统] Original message body.'));
    const explicit=inbox.readout({action:'read',id:'message_1'}),implicit=inbox.readout({id:'message_1'});
    expect(implicit).toEqual(explicit);expect(implicit.text).toContain('[Minecraft收到的消息 message_1]');
    expect(inbox.readout({action:'search',query:'Original',id:'message_1'}).failed).toBe(true);
    inbox.observe(event('[MC 系统] Unrelated body.','2026-01-01T00:01:00Z'));
    expect(inbox.readout({id:'message_1'}).meta).toEqual(explicit.meta);
    inbox.observe(event('[MC 系统] Original message body.','2026-01-01T00:02:00Z'));
    expect(inbox.readout({id:'message_1'}).meta).not.toEqual(explicit.meta);
    const other=new MessageInbox('other.test:25565:ag_Player');other.observe(event('[MC 系统] Original message body.'));
    expect(other.readout({id:'message_1'}).meta).not.toEqual(explicit.meta);
  });
  it('filters compatibility keyword searches and rejects missing or conflicting search terms', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    inbox.observe(event('[MC 系统] 麦田成熟了'));
    inbox.observe(event('[MC 系统] 星芒箭命中'));
    expect(inbox.readout({ action: 'search', keyword: '麦田' }).text).toContain('匹配 1 条');
    expect(inbox.readout({ action: 'search', keyword: '麦田' }).text).not.toContain('星芒箭');
    expect(inbox.readout({ action: 'search' }).failed).toBe(true);
    expect(inbox.readout({ action: 'search', query: '麦田', keyword: '星芒箭' }).failed).toBe(true);
  });
  it('keeps private source and original timestamp without recording HUD or self echoes', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    const raw = '[MC 私聊] [控制台 -> 我] 新技能说明请用 /help skills 查看。';
    inbox.observe(event(raw));
    inbox.observe(event('[MC 动作栏] 魔力 50/100'));
    inbox.observe(event('[MC 私聊发出] You whisper to Alex: 好的'));
    inbox.observe(event('[MC] Self: 自己说的话'), false);
    expect(inbox.readout({}).text).toContain('匹配 1 条');
    expect(inbox.index()).toContain('[private] 2026-01-01T00:00:00Z');
    const read = inbox.readout({ action: 'read', id: 'message_1' }).text;
    expect(read).toContain(raw);
    expect(read).toContain('senderKey=minecraft');
    expect(read).toContain('旧消息不证明当前状态');
    expect(inbox.index()).toContain('1 条未标记已考虑');
  });

  it('separates querying, reading and explicit review across reconstruction', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mymc-inbox-'));
    try {
      const inbox = new MessageInbox('example.test:25565:ag_Player', dir);
      inbox.observe(event('[MC 系统] [活动] 居民事务板已更新。'));
      inbox.observe({ ...event('[MC 私聊] Alex: 一起去看看', '2026-01-01T00:01:00Z', 'Alex'),
        meta: { channel: 'private', uname: 'Alex', identityEvidence: 'packet-sender', chatTransport: 'chat', senderUuid: 'uuid-alex' } });
      inbox.readout({ action: 'read', id: 'message_1' });
      expect(inbox.readout({ action: 'review', ids: ['message_1', 'missing'] }).failed).toBe(true);
      expect(inbox.index()).toContain('2 条未标记已考虑');
      expect(inbox.readout({ action: 'review', ids: ['message_1'] }).text).toContain('不表示已执行');
      const restored = new MessageInbox('example.test:25565:ag_Player', dir);
      expect(restored.index()).toContain('1 条未标记已考虑');
      expect(restored.readout({ id: 'message_2' }).text).toContain('"identityEvidence":"packet-sender"');
      expect(restored.readout({ query: '居民事务板' }).text).toContain('匹配 0 条');
      expect(restored.readout({ action: 'search', status: 'all', query: '居民事务板' }).text).toContain('message_1');
      expect(new MessageInbox('other.test:25565:ag_Player', dir).index()).toBe('');
      expect(new MessageInbox('example.test:25565:ag_Other', dir).index()).toBe('');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('consolidates repeated system text while retaining changed notices and repeated player speech', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    const raw = '[MC 系统] [活动] 新玩法已开放。';
    inbox.observe(event(raw));
    inbox.readout({ action: 'review', ids: ['message_1'] });
    inbox.observe(event(raw, '2026-01-01T01:00:00Z'));
    inbox.observe(event('[MC 系统] [活动] 新玩法暂停维护。', '2026-01-01T01:01:00Z'));
    for (let i = 0; i < 2; i++) inbox.observe(event('[MC 私聊] Alex: 过来一下', '2026-01-01T01:02:00Z', 'Alex'));
    expect(inbox.readout({ status: 'all' }).text).toContain('匹配 4 条');
    expect(inbox.readout({}).text).toContain('匹配 3 条');
    expect(inbox.readout({ action: 'read', id: 'message_1' }).text).toContain('收到 2 次');
    expect(inbox.readout({ action: 'read', id: 'message_1' }).text).toContain('最近 2026-01-01T01:00:00Z');
  });

  it('bounds the index and paged list without expanding full messages into every request', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    for (let i = 0; i < 23; i++) inbox.observe(event(`[MC 系统] Notice ${i} ${'正文'.repeat(1000)}`));
    inbox.observe(event('[MC 私聊] Alex: 技能说明 /help skills', '2026-01-01T00:01:00Z', 'Alex'));
    expect(inbox.index().length).toBeLessThan(700);
    const page = inbox.readout({ limit: 2, offset: 1 }).text;
    expect(page).toContain('展示 2 条');
    expect(page).toContain('message_23');
    expect(page).not.toContain('message_24');
    expect(page.length).toBeLessThan(700);
    expect(inbox.readout({ action: 'read', id: 'message_23' }).text).toContain('正文'.repeat(1000));
    expect(inbox.readout({ channel: 'private', query: 'SKILLS' }).text).toContain('匹配 1 条');
  });

  it('evicts reviewed records first and reports the retention boundary', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    for (let i = 0; i < MESSAGE_LIMIT; i++) inbox.observe(event(`[MC 系统] Notice ${i}`));
    inbox.readout({ action: 'review', ids: ['message_2'] });
    inbox.observe(event('[MC 系统] 最新公告'));
    expect(inbox.readout({ action: 'read', id: 'message_1' }).failed).toBeUndefined();
    expect(inbox.readout({ action: 'read', id: 'message_2' }).failed).toBe(true);
    expect(inbox.readout({ status: 'all' }).text).toContain(`匹配 ${MESSAGE_LIMIT} 条`);
    expect(inbox.readout({ status: 'all' }).text).toContain('已移出 1 条');
  });

  it('reports unreadable history and keeps the damaged file while receiving new messages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mymc-inbox-damaged-'));
    try {
      const inbox = new MessageInbox('example.test:25565:ag_Player', dir);
      inbox.observe(event('[MC 系统] 旧公告'));
      const path = join(dir, readdirSync(dir)[0]);
      writeFileSync(path, '{broken');
      const restored = new MessageInbox('example.test:25565:ag_Player', dir);
      expect(restored.index()).toContain('历史未验证');
      restored.observe(event('[MC 系统] 新公告'));
      expect(restored.readout({}).text).toContain('新公告');
      expect(restored.index()).toContain('历史未验证');
      expect(readFileSync(path, 'utf8')).toBe('{broken');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('reports oversized originals and does not merge different unseen suffixes', () => {
    const inbox = new MessageInbox('example.test:25565:ag_Player');
    const common = '[MC 系统] ' + '详情'.repeat(20_000);
    inbox.observe(event(common + 'A'));
    inbox.observe(event(common + 'B'));
    expect(inbox.readout({}).text).toContain('匹配 2 条');
    expect(inbox.readout({ action: 'read', id: 'message_1' }).text).toContain('正文超过保存上限');
  });

  it('retains live observations on write failure and reports recovery after a later save', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mymc-inbox-write-'));
    const missing = join(dir, 'missing');
    try {
      const inbox = new MessageInbox('example.test:25565:ag_Player', missing);
      expect(() => inbox.observe(event('[MC 系统] 新公告'))).toThrow();
      expect(inbox.readout({}).text).toContain('新公告');
      expect(inbox.index()).toContain('重载后恢复未验证');
      expect(inbox.readout({ action: 'review', ids: ['message_1'] }).failed).toBe(true);
      mkdirSync(missing);
      inbox.observe(event('[MC 系统] 下一条公告'));
      expect(inbox.index()).not.toContain('写入失败');
      const restored = new MessageInbox('example.test:25565:ag_Player', missing);
      expect(restored.readout({ status: 'all' }).text).toContain('匹配 2 条');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
