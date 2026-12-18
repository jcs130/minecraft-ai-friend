import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { gameChatAddress } from '../core/game-chat-lane.ts';
import { FALLBACK_DEFAULTS, PolicyBook, parsePolicy, renderPolicy, renderPolicyEnv } from '../core/policy.ts';
import { installServerChatPolicy } from '../core/server-profiles.ts';
import { SocialRosterBook, effectiveFamiliarity } from '../core/social-roster.ts';
import { snapshotFromBot, narrateWorldSegments } from '../core/terrain.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MinecraftChatProvenance } from '../src/chat-provenance.ts';
import { classifyWake } from '../src/client/context-budget.ts';
import { methodHarness } from './method-harness.ts';

const dirs: string[] = [];
const rigs: ReturnType<typeof methodHarness>[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const r of rigs.splice(0)) r.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const players = {
  Fishy: { username: 'Fishy', uuid: 'uuid-fishy' },
  LittleFish0510: { username: 'LittleFish0510', uuid: 'uuid-littlefish' },
  ag_cormy: { username: 'ag_cormy', uuid: 'uuid-cormy' },
};

describe('MinecraftChatProvenance bracketed and localized whispers', () => {
  it('parses EssentialsX/Paper bracketed incoming whispers including nil UUID system packets and Chinese vanilla whispers', () => {
    const provenance = new MinecraftChatProvenance();
    const cases = [
      { text: '[Fishy -> 我] 听得到吗', pos: 'system', sender: null, self: 'ag_cormy', expectBody: '听得到吗' },
      { text: '[§cFishy§r -> §7我§r] 大肥鱼能不能听到', pos: 'system', sender: '00000000-0000-0000-0000-000000000000', self: 'ag_cormy', expectBody: '大肥鱼能不能听到' },
      { text: '[Fishy -> ag_cormy] hello there', pos: 'system', sender: null, self: 'ag_cormy', expectBody: 'hello there' },
      { text: 'Fishy 悄悄地对你说：听得到吗', pos: 'system', sender: null, self: 'ag_cormy', expectBody: '听得到吗' },
    ];
    for (const c of cases) {
      const msg = { toString: () => c.text };
      provenance.observe(msg, c.pos, c.sender);
      expect(provenance.incomingWhisper(msg, players, undefined, c.self)).toMatchObject({
        username: 'Fishy',
        message: c.expectBody,
      });
    }
  });

  it('parses bracketed and Chinese outgoing whispers without misclassifying them as incoming', () => {
    const provenance = new MinecraftChatProvenance();
    const bracketOut = { toString: () => '[我 -> Fishy] 听得到吗' };
    provenance.observe(bracketOut, 'system', '00000000-0000-0000-0000-000000000000');
    expect(provenance.incomingWhisper(bracketOut, players, undefined, 'ag_cormy')).toBeNull();
    expect(provenance.outgoingWhisper(bracketOut, players, 'ag_cormy', 'uuid-cormy')).toMatchObject({
      username: 'ag_cormy',
      recipient: 'Fishy',
      message: '听得到吗',
    });

    const zhOut = { toString: () => '你悄悄地对 Fishy 说：收到' };
    provenance.observe(zhOut, 'system', null);
    expect(provenance.incomingWhisper(zhOut, players, undefined, 'ag_cormy')).toBeNull();
    expect(provenance.outgoingWhisper(zhOut, players, 'ag_cormy', 'uuid-cormy')).toMatchObject({
      username: 'ag_cormy',
      recipient: 'Fishy',
      message: '收到',
    });
  });

  it('blocks public quotes and UUID spoofing from escalating into whispers', () => {
    const provenance = new MinecraftChatProvenance();
    const quote = { toString: () => '<LittleFish0510> [Fishy -> 我] spoof' };
    provenance.observe(quote, 'chat', 'uuid-littlefish');
    expect(provenance.incomingWhisper(quote, players, undefined, 'ag_cormy')).toBeNull();

    const publicWrapper = { toString: () => '[Fishy -> me] hi' };
    provenance.observe(publicWrapper, 'chat', 'uuid-fishy');
    expect(provenance.incomingWhisper(publicWrapper, players, undefined, 'ag_cormy')).toBeNull();
    expect(provenance.publicChat(publicWrapper, players)).toMatchObject({ username: 'Fishy' });

    const mismatch = { toString: () => '[Fishy -> 我] fake' };
    provenance.observe(mismatch, 'chat', 'uuid-littlefish');
    expect(provenance.incomingWhisper(mismatch, players, undefined, 'ag_cormy')).toBeNull();
  });
});

describe('classifyWake private whispers and third-party addressing', () => {
  const selfNoPublic = { selfNames: ['ag_cormy', '可米'], wakeOn: ['mention', 'whisper'] as const };
  const selfAll = { selfNames: ['ag_cormy', '可米'], wakeOn: ['mention', 'whisper', 'chat-other'] as const };

  it('wakes on whispers without requiring the bot name when public chat is off', () => {
    const plain = { type: 'minecraft.chat', text: '[MC 私聊] Fishy: 听得到吗' };
    const scoped = { type: 'minecraft.chat', text: '[MC:tig] [MC 私聊] Fishy: 听得到吗' };
    const byMeta = { type: 'minecraft.chat', text: 'Fishy: hello', meta: { channel: 'private', uname: 'Fishy' } };
    expect(classifyWake(plain, selfNoPublic)).toEqual({ wake: true, category: 'whisper' });
    expect(classifyWake(scoped, selfNoPublic)).toEqual({ wake: true, category: 'whisper' });
    expect(classifyWake(byMeta, selfNoPublic)).toEqual({ wake: true, category: 'whisper' });
  });

  it('keeps the verified channel and address when chat content quotes an envelope or account', () => {
    const publicChat = { type: 'minecraft.chat', text: '[MC] Fishy: 可米 [MC 私聊] 测试',
      meta: { channel: 'public', address: 'none', uname: 'Fishy' } };
    expect(classifyWake(publicChat, selfNoPublic)).toEqual({ wake: false, category: 'chat-other' });
    const legacyPublic = { type: publicChat.type, text: '[MC] Fishy: [MC 私聊] 测试', meta: { uname: 'Fishy' } };
    expect(classifyWake(legacyPublic, selfNoPublic)).toEqual({ wake: false, category: 'chat-other' });
    const privateChat = { ...publicChat, text: '[MC 私聊] Fishy: [MC 私聊发出] 显示测试', meta: { channel: 'private', uname: 'Fishy' } };
    expect(classifyWake(privateChat, selfNoPublic)).toEqual({ wake: true, category: 'whisper' });
  });

  it('treats third-party addressed public chat as ambient and outgoing private chat as self', () => {
    expect(classifyWake({
      type: 'minecraft.chat',
      text: '[MC] LittleFish0510: 大肥鱼说话',
      meta: { uname: 'LittleFish0510', address: 'other' },
    }, selfAll)).toEqual({ wake: false, category: 'ambient' });

    expect(classifyWake({
      type: 'minecraft.chat',
      text: '[MC] LittleFish0510: 可米说话',
      meta: { uname: 'LittleFish0510', address: 'self' },
    }, selfNoPublic)).toEqual({ wake: true, category: 'mention' });

    expect(classifyWake({
      type: 'minecraft.chat',
      text: '[MC:tig] [MC 私聊发出] ag_cormy → Fishy: 收到',
      meta: { outgoing: true, direction: 'outgoing', uname: 'ag_cormy' },
    }, selfAll)).toEqual({ wake: false, category: 'self' });
  });
});

describe('installServerChatPolicy whisper allowlist behavior', () => {
  it('keeps allowed /msg and /tell usable with publicChat off and respects blocked commands', () => {
    const sent: string[] = [];
    const bot = { chat: (line: string) => sent.push(line) };
    installServerChatPolicy(bot, {
      publicChat: false,
      commands: { mode: 'allowlist', allow: ['list', 'msg', 'tell'], minIntervalMs: 0 },
    });
    expect(() => bot.chat('hi')).toThrow(/^LOCAL_PUBLIC_CHAT_DISABLED/);
    expect(() => bot.chat('/rtp')).toThrow(/^LOCAL_COMMAND_NOT_ALLOWED/);
    bot.chat('/msg Fishy 听得到');
    bot.chat('/tell Fishy 马上来');
    expect(sent).toEqual(['/msg Fishy 听得到', '/tell Fishy 马上来']);

    const sentBlocked: string[] = [];
    const blockedBot = { chat: (line: string) => sentBlocked.push(line) };
    installServerChatPolicy(blockedBot, {
      publicChat: false,
      commands: { mode: 'allowlist', allow: ['msg'], block: ['msg'], minIntervalMs: 0 },
    });
    expect(() => blockedBot.chat('/msg Fishy hi')).toThrow(/^LOCAL_COMMAND_BLOCKED/);
  });
});

describe('gameChatAddress third-party detection and mc_policy.chatListen', () => {
  it('detects third-party nicknames and preserves unaddressed mentions', () => {
    const own = ['ag_cormy', '可米'];
    const known = ['Fishy', 'LittleFish0510', '大肥鱼'];
    expect(gameChatAddress('大肥鱼说话', own, known)).toBe('other');
    expect(gameChatAddress('大肥鱼你还记得你哪里有营地吗', own, known)).toBe('other');
    expect(gameChatAddress('LittleFish0510什么时候弄好', own, known)).toBe('other');
    expect(gameChatAddress('喂大肥鱼说话', own, known)).toBe('other');
    expect(gameChatAddress('我就是大肥鱼，等会儿找可米', own, known)).toBe('none');
    expect(gameChatAddress('@可米你在哪', own, known)).toBe('self');
    expect(gameChatAddress('@Alex你在哪', ['Alex'], [])).toBe('self');
    expect(gameChatAddress('@AlexTwo你在哪', ['Alex'], [])).toBe('other');
    expect(gameChatAddress('@可米快你在哪', ['可米'], ['可米快'])).toBe('other');
    expect(gameChatAddress('可米说话', own, known)).toBe('self');
    expect(gameChatAddress('可米快 在吗', ['可米快'], ['可米'])).toBe('self');
    expect(gameChatAddress('可米快 在吗', ['可米'], ['可米快'])).toBe('other');
  });

  it('persists chatListen in PolicyBook and includes it in policy renderings', () => {
    const dir = tempDir('policy-chatlisten-');
    const file = join(dir, 'policy.json');
    expect(parsePolicy({ chatListen: 'mentioned' }).patch).toEqual({ chatListen: 'mentioned' });
    const book = new PolicyBook(file);
    book.set({ chatListen: 'private' });
    expect(new PolicyBook(file).get().chatListen).toBe('private');
    expect(renderPolicy(book.get(), FALLBACK_DEFAULTS, false)).toContain('聊天只收私聊（公聊全部只存档）');
    expect(renderPolicyEnv(book.get(), false)).toContain('聊天只收私聊（公聊全部只存档）');
  });
});

describe('SocialRosterBook and terrain player descriptions', () => {
  it('stores profiles across worlds, enforces unique aliases unless reassign:true, and applies gentle decay with close-friend floors', () => {
    let now = Date.parse('2026-11-01T00:00:00Z');
    const dir = tempDir('social-roster-');
    const book = new SocialRosterBook(dir, () => now);
    const scope = { realm: 'play.example.test:25565', account: 'microsoft:ag_cormy', agent: '可米' };

    book.setProfile(scope, {
      account: 'Fishy',
      aliases: ['大肥鱼'],
      relation: '挚友兼领航搭档',
      notes: '常和可米一起造船探险',
      familiarity: 88,
      affinity: 85,
      pinned: true,
    });
    expect(() => book.setProfile(scope, {
      account: 'LittleFish0510',
      aliases: ['大肥鱼'],
    })).toThrow(/不要把不同玩家的昵称记混/);

    book.setProfile(scope, {
      account: 'LittleFish0510',
      aliases: ['小鱼小号'],
      relation: '朋友小号',
      familiarity: 35,
    });

    // Reload across worlds on the same server scope.
    const reloaded = new SocialRosterBook(dir, () => now);
    expect(reloaded.resolveAccount(scope, '大肥鱼')).toMatchObject({ status: 'ok', account: 'Fishy', matchedBy: 'alias' });
    reloaded.setProfile(scope, { account: 'LittleFish0510', aliases: ['小大肥鱼'], reassign: false });
    expect(reloaded.knownOtherNames(scope, 'ag_cormy')).toEqual(expect.arrayContaining(['Fishy', '大肥鱼', 'LittleFish0510']));

    const summary = reloaded.renderFactsSummary(scope, ['Fishy', 'LittleFish0510'], 'ag_cormy');
    expect(summary).toContain('大肥鱼');
    expect(summary).toContain('Fishy ≠ LittleFish0510');

    // Gentle decay after 40 days keeps close/pinned friend above floor (>= 50).
    now += 40 * 86_400_000;
    const fishy = reloaded.getProfile(scope, 'Fishy')!;
    expect(effectiveFamiliarity(fishy, now)).toBeGreaterThanOrEqual(50);

    // Reassign alias explicitly works.
    reloaded.setProfile(scope, { account: 'LittleFish0510', aliases: ['大肥鱼'], reassign: true });
    expect(reloaded.getProfile(scope, 'Fishy')?.aliases).toEqual([]);
    expect(reloaded.getProfile(scope, 'LittleFish0510')?.aliases).toContain('大肥鱼');
  });

  it('keeps display-only bodies visible without inventing social identities or exposing their render UUID', () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const uuid = 'a1111111-2222-4111-8111-111111111111';
    const snap = snapshotFromBot(r.bot, { scanBlocks: false });
    const item = { name: '§b[伙伴] §f示例', kind:'player' as const, entityId:25, uuid,
      note:'entityId=25，名字「[伙伴] 示例」，UUID='+uuid, direction:null, distance:2, dy:0, visible:true };
    snap.entities = [item, { ...item, name:'普通账号', uuid:undefined, entityId:26, note:'entityId=26' }];
    const describe = vi.fn((_name: string) => '已认识');
    const life = narrateWorldSegments(snap,null,null,'current',describe).find(s=>s.key==='life')!;
    for (const text of [life.text, life.commentaryText]) {
      expect(text).toContain('[伙伴] 示例（外观显示名');
      expect(text).toContain('entityId=25');
      expect(text).toContain('普通账号（玩家，已认识');
      expect(text).not.toContain(uuid);
    }
    expect(describe.mock.calls.every(([name])=>name==='普通账号')).toBe(true);
    expect(item.note).toContain(uuid);
    expect(item.kind).toBe('player');
  });

  it('separates tracked display bodies from accounts, invalidating comparison on new evidence', () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const snap = snapshotFromBot(r.bot, { scanBlocks: false });
    const obs = { source:'nearby-entity-tracking',visibility:'occluded' };
    snap.entities = [{ name:'Display',kind:'player',entityId:33,visible:false,observation:obs,
      distance:4,direction:null,dy:0 }] as typeof snap.entities;
    const life = (projected:boolean) => narrateWorldSegments(snap,null,null,'current',
      ()=>'已认识',false,name=>projected&&name==='Display').find(s=>s.key==='life')!;
    const before=life(false),after=life(true);
    expect(before.text).toContain('玩家已认识');
    expect(after.text).toContain('视线被遮挡，外观显示名');
    expect(after.text).not.toContain('已认识');
    expect(before.cmp).not.toBe(after.cmp);
  });

  it('injects describePlayer details into terrain.ts player segments', () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    Object.assign(r.bot, {
      players: { ...r.bot.players, ...players },
      entities: {
        10: { id: 10, type: 'player', username: 'Fishy', position: new Vec3(4, 64, 0) },
        11: { id: 11, type: 'player', username: 'Stranger', position: new Vec3(6, 64, 0) },
      },
    });
    const snap = snapshotFromBot(r.bot as any);
    const segs = narrateWorldSegments(snap, null, null, 'current', name =>
      name === 'Fishy' ? '昵称:大肥鱼，挚友，熟人·熟悉75' : null);
    const lifeSeg = segs.find(s => s.key === 'life')?.text ?? '';
    expect(lifeSeg).toContain('Fishy（玩家，昵称:大肥鱼，挚友，熟人·熟悉75');
    expect(lifeSeg).toContain('Stranger（玩家，关系未确认');
  });
});

describe('MinecraftWorld end-to-end whispers, third-party chat gating, mc_social, and mc_chat reply routing', () => {
  it('expires an implicit recipient on route changes, identity changes, and age, while keeping explicit private sends', async () => {
    const dir = tempDir('whisper-reply-');
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ dataDir: dir, cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    rigs.push(r);
    const world = r.world as any;
    world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    Object.assign(r.bot, { players: { ...players }, username: 'ag_cormy' });
    world.hookMessageEvents(r.bot);
    const ctx = { role: 'test', log: r.host.log, callId: 'reply' };
    const mcChat = world.tools().find((t: any) => t.name === 'mc_chat');
    const reply = () => mcChat.handler({ text: '回复', reply: true }, ctx);
    const receive = () => r.bot.emit('message', { toString: () => '[Fishy -> 我] 收到吗' }, 'system', null);

    expect(await reply()).toMatchObject({failed:true,data:{status:'not_dispatched',sent:false,code:'chat.no_verified_whisper'},
      feedback:{outcomeKind:'fail_precondition',code:'chat.no_verified_whisper'}});
    const rejectedNative = { translate: 'commands.message.display.incoming',
      with: ['Fishy', '来源与账号不符'], toString: () => '来源与账号不符' };
    r.bot.emit('message', rejectedNative, 'chat', 'uuid-littlefish');
    await Promise.resolve();
    expect(r.host.events.filter((event: any) => event.meta?.channel === 'private')).toEqual([]);
    expect((await reply()).failed).toBe(true);

    receive();
    world.connectionGeneration++;
    expect((await reply()).failed).toBe(true);
    receive();
    world.cfg.fakeHost = 'alternate.example';
    expect((await reply()).failed).toBe(true);
    receive();
    r.bot.players.Fishy = { ...players.Fishy, uuid: 'uuid-replacement' };
    expect((await reply()).failed).toBe(true);
    receive();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * 60_000 + 1);
    try { expect((await reply()).failed).toBe(true); }
    finally { clock.mockRestore(); }

    expect(r.said).toEqual([]);
    expect((await mcChat.handler({ text: '单独的私聊', to: 'Fishy' }, ctx)).failed).not.toBe(true);
    expect(r.said).toEqual(['/msg Fishy 单独的私聊']);
  });

  it('handles bracketed whispers, prevents misclassified public chat, filters third-party calls, and routes mc_chat replies', async () => {
    const dir = tempDir('world-chat-');
    const r = methodHarness('1.21.1', () => new MinecraftWorld({
      dataDir: dir,
      cfg: { ...structuredClone(MINECRAFT_DEFAULTS), serverSafety: { publicChat: false } },
    }));
    rigs.push(r);
    const world = r.world as any;
    world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    Object.assign(r.bot, { players: { ...players }, username: 'ag_cormy' });
    world.hookMessageEvents(r.bot);

    const tools = world.tools();
    const mcSocial = tools.find((t: any) => t.name === 'mc_social')!;
    const mcChat = tools.find((t: any) => t.name === 'mc_chat')!;
    const mcPolicy = tools.find((t: any) => t.name === 'mc_policy')!;
    const ctx = { role: 'test', log: r.host.log, callId: 'c1' };

    // Register social roster profile via mc_social
    const socialRes = await mcSocial.handler({
      action: 'set',
      account: 'Fishy',
      aliases: ['大肥鱼'],
      relation: '好朋友',
      notes: '在黑森林营地等我',
      familiarity: 75,
      affinity: 80,
    }, ctx);
    expect(socialRes.failed).not.toBe(true);

    // Bracketed whisper + Mineflayer duplicate chat fallback on same object
    const incomingBracket = { toString: () => '[§cFishy§r -> §7我§r] 听得到吗' };
    r.bot.emit('message', incomingBracket, 'system', '00000000-0000-0000-0000-000000000000');
    r.bot.emit('chat', 'Fishy', '我] 听得到吗', '', incomingBracket);
    await Promise.resolve();

    const chatEvents = r.host.events.filter((e: any) => e.type === 'minecraft.chat');
    expect(chatEvents).toHaveLength(1);
    expect(chatEvents[0]).toMatchObject({
      senderKey: 'Fishy',
      text: '[MC 私聊] Fishy: 听得到吗',
      meta: { channel: 'private', uname: 'Fishy', replyTo: 'Fishy', socialNote: '昵称:大肥鱼；好朋友' },
    });

    // Third-party call via normal chat & via fallback message event are both suppressed (deliver: false)
    const countBefore = r.host.events.length;
    r.bot.emit('chat', 'LittleFish0510', '大肥鱼说话', '', { toString: () => '<LittleFish0510> 大肥鱼说话' });
    const fallbackThirdParty = {
      toString: () => '<LittleFish0510> 大肥鱼你还记得你哪里有营地吗',
      with: [{ toString: () => 'LittleFish0510' }, { toString: () => '大肥鱼你还记得你哪里有营地吗' }],
    };
    r.bot.emit('message', fallbackThirdParty, 'chat', 'uuid-littlefish');
    await new Promise(resolve => setTimeout(resolve, 10));

    const thirdPartyPushOpts = r.host.pushOpts.slice(countBefore);
    expect(thirdPartyPushOpts.length).toBe(2);
    expect(thirdPartyPushOpts.every((opt: any) => opt?.deliver === false)).toBe(true);

    // Only an explicit recipient or explicit request to reply uses the private channel.
    const replyRes = await mcChat.handler({ text: '听得到', reply: true }, ctx);
    expect(replyRes.failed).not.toBe(true);
    const aliasRes = await mcChat.handler({ text: '马上去营地', to: '大肥鱼' }, ctx);
    expect(aliasRes.failed).not.toBe(true);
    const autoPrivateRes = await mcChat.handler({ text: '关公聊后直接回你' }, ctx);
    expect(autoPrivateRes.failed).toBe(true);
    expect(r.said).toEqual([
      '/msg Fishy 听得到',
      '/msg Fishy 马上去营地',
    ]);

    // mc_policy chatListen:'mentioned' archives distant unaddressed chatter while allowing explicit mentions and <=12m face-to-face players
    await mcPolicy.handler({ chatListen: 'mentioned' }, ctx);
    const beforeMentioned = r.host.events.length;
    r.bot.emit('chat', 'LittleFish0510', '好多怪啊', '', { toString: () => '<LittleFish0510> 好多怪啊' });
    expect(r.host.pushOpts[beforeMentioned]).toMatchObject({ deliver: false });
    const beforeMentionCall = r.host.events.length;
    r.bot.emit('chat', 'LittleFish0510', '@ag_cormy 过来一下', '', { toString: () => '<LittleFish0510> @ag_cormy 过来一下' });
    expect(r.host.pushOpts[beforeMentionCall]?.deliver).not.toBe(false);
    // Nearby player within 12 blocks speaking unaddressed is delivered as piggyback
    (r.bot.entities as Record<string, unknown>).p1 = {
      type: 'player', username: 'LittleFish0510', isValid: true,
      position: r.bot.entity.position.offset(5, 0, 0),
    };
    const beforeNearby = r.host.events.length;
    r.bot.emit('chat', 'LittleFish0510', '走吧一起挖矿', '', { toString: () => '<LittleFish0510> 走吧一起挖矿' });
    expect(r.host.pushOpts[beforeNearby]).toMatchObject({ trigger: 'piggyback' });
    delete (r.bot.entities as Record<string, unknown>).p1;

    // Outbound mc_chat social etiquette rate-limiter: blocks rapid unsolicited whispers & enforces 1-reply-per-whisper-turn cadence
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 10_000);
    const firstUnsolicited = await mcChat.handler({ text: '你在哪呀', to: 'OtherPlayer' }, ctx);
    expect(firstUnsolicited.failed).not.toBe(true);
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 10_000);
    const secondUnsolicited = await mcChat.handler({ text: '怎么不回我呀', to: 'OtherPlayer' }, ctx);
    expect(secondUnsolicited.failed).toBe(true);
    expect(secondUnsolicited.text).toContain('主动私聊冷却中');

    // Once LittleFish0510 whispers us, 1 private reply succeeds, then a second rapid follow-up before they whisper again is throttled
    r.bot.emit('message', { toString: () => '[LittleFish0510 -> 我] 你在哪呀' }, 'system', '00000000-0000-0000-0000-000000000000');
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 10_000);
    expect((await mcChat.handler({ text: '我马上过去', to: 'LittleFish0510' }, ctx)).failed).not.toBe(true);
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 10_000);
    const secondFollowup = await mcChat.handler({ text: '再补一句', to: 'LittleFish0510' }, ctx);
    expect(secondFollowup.failed).toBe(true);
    expect(secondFollowup.text).toContain('不要连发多条私聊刷屏');
    // When LittleFish0510 whispers again, reply budget resets immediately
    r.bot.emit('message', { toString: () => '[LittleFish0510 -> 我] 好呀等你' }, 'system', '00000000-0000-0000-0000-000000000000');
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 10_000);
    expect((await mcChat.handler({ text: '收到！', to: 'LittleFish0510' }, ctx)).failed).not.toBe(true);

    // Public unsolicited mc_chat cooldown: blocks rapid second unsolicited public chat when nobody addressed us, unlocks on explicit mention
    const pubHarness = methodHarness('1.21.1', () => new MinecraftWorld({
      cfg: structuredClone(MINECRAFT_DEFAULTS),
    }));
    rigs.push(pubHarness);
    const pubWorld = pubHarness.world as any;
    pubWorld.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    Object.assign(pubHarness.bot, { players: { ...players }, username: 'ag_cormy' });
    pubWorld.hookMessageEvents(pubHarness.bot);
    const pubChat = pubWorld.tools().find((t: any) => t.name === 'mc_chat')!;
    const pubPolicy = pubWorld.tools().find((t: any) => t.name === 'mc_policy')!;
    const pCtx = { role: 'test', log: pubHarness.host.log, callId: 'p1' };
    await pubPolicy.handler({ chatListen: 'mentioned' }, pCtx);
    expect((await pubChat.handler({ text: '大家好呀' }, pCtx)).failed).not.toBe(true);
    Reflect.set(pubWorld, 'lastOutboundMcChatAt', Date.now() - 10_000);
    const throttledPub = await pubChat.handler({ text: '有人在吗' }, pCtx);
    expect(throttledPub.failed).toBe(true);
    expect(throttledPub.text).toContain('公屏主动发言冷却中');
    // Once a player calls CorMy on public chat, public reply is immediately allowed
    pubHarness.bot.emit('chat', 'LittleFish0510', '@ag_cormy 你在哪', '', { toString: () => '<LittleFish0510> @ag_cormy 你在哪' });
    Reflect.set(pubWorld, 'lastOutboundMcChatAt', Date.now() - 10_000);
    expect((await pubChat.handler({ text: '我就在丛林这边！' }, pCtx)).failed).not.toBe(true);

    // mc_policy chatListen:'private' suppresses unaddressed/mentioned public chat while keeping whispers delivered
    await mcPolicy.handler({ chatListen: 'private' }, ctx);
    const beforeListenTest = r.host.events.length;
    r.bot.emit('chat', 'LittleFish0510', '可米过来一下', '', { toString: () => '<LittleFish0510> 可米过来一下' });
    expect(r.host.pushOpts[beforeListenTest]).toMatchObject({ deliver: false });

    const secondWhisper = { toString: () => '[Fishy -> 我] 只开私聊也收得到吧' };
    r.bot.emit('message', secondWhisper, 'system', null);
    await Promise.resolve();
    const lastIdx = r.host.events.length - 1;
    expect(r.host.events[lastIdx]).toMatchObject({ text: '[MC 私聊] Fishy: 只开私聊也收得到吧' });
    expect(r.host.pushOpts[lastIdx]).not.toMatchObject({ deliver: false });

    // requestFacts() exposes socialRoster cross-world summary
    const facts = world.requestFacts();
    expect(facts?.parts.find((p: any) => p.key === 'socialRoster')?.text).toContain('Fishy(在线)，昵称[大肥鱼]');
  });
});
