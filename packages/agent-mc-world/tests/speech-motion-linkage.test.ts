import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { skillGesture } from '../core/skills-social.ts';
import { executeIdleAction, sampleIdleActions } from '../core/idle-actions.ts';
import { extractAvatarStageCue, pickSpeechIdleAction, SpeechMotionWatcher } from '../core/speech-motion-bridge.ts';
import { describeSkill } from '../core/receipt.ts';

function makeBot(options: { onGround?: boolean; heldItem?: string | null; feetBlock?: string } = {}) {
  const controls: Record<string, boolean> = {};
  const swings: string[] = [];
  const looks: Array<{ yaw: number; pitch: number }> = [];
  const bot: any = {
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onGround: options.onGround ?? true },
    heldItem: options.heldItem ? { name: options.heldItem } : null,
    entities: {},
    players: {
      Alice: {
        entity: { id: 2, type: 'player', isValid: true, height: 1.8, position: new Vec3(2.5, 64, 0.5) },
      },
    },
    world: { raycast: () => null },
    blockAt: (p: Vec3) => ({
      name: p.y < 64 ? 'stone' : p.y === 64 ? (options.feetBlock ?? 'air') : 'air',
      boundingBox: p.y < 64 ? 'block' : 'empty',
      shapes: p.y < 64 ? [[0, 0, 0, 1, 1, 1]] : [],
      getProperties: () => ({}),
    }),
    getControlState: (k: string) => !!controls[k],
    setControlState: (k: string, v: boolean) => { controls[k] = v; },
    swingArm: (hand: string) => { swings.push(hand); },
    look: async (yaw: number, pitch: number) => {
      bot.entity.yaw = yaw;
      bot.entity.pitch = pitch;
      looks.push({ yaw, pitch });
    },
    lookAt: async () => { looks.push({ yaw: bot.entity.yaw, pitch: bot.entity.pitch }); },
  };
  return { bot, controls, swings, looks };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('supports solo and player-targeted gesture motions with safety guards', async () => {
  const { bot, controls, swings, looks } = makeBot();
  const ctx: any = { aborted: () => false, bodyState: () => ({ combatActive: false }) };

  const resJump = await skillGesture(bot, { skill: 'gesture', motion: 'jump_cheer' }, ctx);
  expect(resJump).toContain('原地开心地轻跳了两下');
  expect(controls.jump).toBe(false);

  const resCrouch = await skillGesture(bot, { skill: 'gesture', name: 'Alice', motion: 'crouch_greeting' }, ctx);
  expect(resCrouch).toContain('面向 Alice 友好地连续轻蹲了两下');
  expect(controls.sneak).toBe(false);

  const resSpin = await skillGesture(bot, { skill: 'gesture', motion: 'spin' }, ctx);
  expect(resSpin).toContain('原地开心地转了一圈');
  expect(looks.length).toBeGreaterThanOrEqual(8);

  const resWave = await skillGesture(bot, { skill: 'gesture', motion: 'wave' }, ctx);
  expect(resWave).toContain('挥了两下手');
  expect(swings).toEqual(['right', 'right']);

  const held = makeBot({ heldItem: 'diamond_sword' });
  await expect(skillGesture(held.bot, { skill: 'gesture', motion: 'wave' }, ctx)).rejects.toThrow('主手腾空');

  const air = makeBot({ onGround: false });
  await expect(skillGesture(air.bot, { skill: 'gesture', motion: 'jump_cheer' }, ctx)).rejects.toThrow('不在地面上');

  const inWater = makeBot({ feetBlock: 'water' });
  await expect(skillGesture(inWater.bot, { skill: 'gesture', motion: 'jump_cheer' }, ctx)).rejects.toThrow('环境不稳');
  await expect(skillGesture(inWater.bot, { skill: 'gesture', motion: 'spin' }, ctx)).rejects.toThrow('环境不稳');
  controls.sneak = true;
  await expect(skillGesture(bot, { skill: 'gesture', motion: 'crouch_greeting' }, ctx)).rejects.toThrow('正在潜行');
  expect(controls.sneak).toBe(true);
});

it('formats describeSkill cleanly for both named and solo gestures', () => {
  expect(describeSkill({ skill: 'gesture', name: 'Alice', motion: 'crouch_greeting' })).toBe('向 Alice 连蹲致意');
  expect(describeSkill({ skill: 'gesture', motion: 'jump_cheer' })).toBe('原地开心连跳');
  expect(describeSkill({ skill: 'gesture', motion: 'spin' })).toBe('原地转圈');
});

it('maps live speech/music cues and avatar-stage state cleanly to safe idle candidates', () => {
  const candidates = [
    { id: 'wave_twice', label: 'wave', category: 'pose' as const },
    { id: 'jump_cheer', label: 'jump', category: 'pose' as const },
    { id: 'nod_twice', label: 'nod', category: 'pose' as const },
    { id: 'shake_head', label: 'shake', category: 'pose' as const },
    { id: 'scan', label: 'scan', category: 'look' as const },
    { id: 'crouch', label: 'crouch', category: 'pose' as const },
  ];

  expect(pickSpeechIdleAction({ text: '[laughs] 挖到钻石啦！' }, candidates)).toBe('jump_cheer');
  expect(pickSpeechIdleAction({ text: '拜拜，明天见～', bodyClip: 'wave' }, candidates)).toBe('wave_twice');
  expect(pickSpeechIdleAction({ text: '才没有躲着呢！' }, candidates)).toBe('shake_head');
  expect(pickSpeechIdleAction({ text: '[surprised] 咦？这是啥' }, candidates)).toBe('scan');
  expect(pickSpeechIdleAction({ text: '[sighs] 好累哦' }, candidates)).toBe('crouch');
  expect(pickSpeechIdleAction({ text: '好呀没问题' }, candidates)).toBe('nod_twice');
  expect(pickSpeechIdleAction({ singing: true }, candidates)).toBe('nod_twice');
  expect(pickSpeechIdleAction({ bodyClip: 'clip-online-cheer' }, candidates)).toBe('jump_cheer');
  expect(pickSpeechIdleAction({ text: '[laughs] 太棒了' }, [{ id: 'look_left', label: 'left', category: 'look' }])).toBeNull();

  const extracted = extractAvatarStageCue({
    ...stageState('speech-1', {}),
    stopped: false,
    actions: [
      stageState('speech-1', { text: '[excited] 成功啦', scope: 'broadcast' }).actions[0],
      { id: 'pres-1', kind: 'presentation', status: 'playing', command: { audioActionId: 'speech-1', expressionWeights: { joy: 0.9 }, bodyClip: 'clip-online-cheer' } },
    ],
  }, 'test');
  expect(extracted).toEqual({
    actionId: 'speech-1',
    text: '[excited] 成功啦',
    expressionWeights: { joy: 0.9 },
    bodyClip: 'clip-online-cheer',
    singing: false,
  });
});

function stageState(id: string, command: Record<string, unknown>, kind = 'speech') {
  const audioOwner = 'real-output';
  const action = { kind, id, avatarId: 'test', status: 'playing', command,
    evidence: { status: 'playing', eventId: id, avatarId: 'test', avatarSha256: 'test-sha', sessionId: audioOwner, role: 'broadcast' } };
  return { protocol: 'avatar-stage/1', activeAvatar: { id: 'test', sha256: 'test-sha' }, audioOwner, foreground: id, actions: [action] };
}

it('ignores queued, unconfirmed, preview, and instrumental audio', () => {
  const started = stageState('song-1', { scope: 'broadcast', mouthSource: 'timed-lyrics' }, 'music-play');
  expect(extractAvatarStageCue(started)?.singing).toBe(true);
  expect(extractAvatarStageCue(started, 'other-avatar')).toBeNull();
  expect(extractAvatarStageCue({ ...started, audioOwner: 'new-owner' })).toBeNull();
  expect(extractAvatarStageCue(stageState('bgm-1', { mouthSource: 'none' }, 'music-play'))).toBeNull();
  expect(extractAvatarStageCue(stageState('preview', { scope: 'preview' }))).toBeNull();
  started.actions[0].status = 'queued';
  expect(extractAvatarStageCue(started)).toBeNull();
  started.actions[0].status = 'playing';
  started.actions[0].evidence.status = 'queued';
  expect(extractAvatarStageCue(started)).toBeNull();
});

it('matches the active connection at delivery time before consuming a speech cue', async () => {
  vi.useFakeTimers();
  let source: string | undefined;
  const onCue = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(stageState('scoped', { text: '早安' }))));
  const watcher = new SpeechMotionWatcher({ endpoint: 'http://127.0.0.1:18431', intervalMs: 100, sourceId: () => source, onCue });
  watcher.start();
  try {
    await vi.advanceTimersByTimeAsync(100);
    source = 'another-avatar';
    await vi.advanceTimersByTimeAsync(100);
    expect(onCue).not.toHaveBeenCalled();
    source = 'test';
    await vi.advanceTimersByTimeAsync(100);
    expect(onCue).toHaveBeenCalledTimes(1);
  } finally {
    watcher.stop();
    vi.unstubAllGlobals();
  }
});

it('drops cooldown cues and does not dispatch a late stage response after stop', async () => {
  vi.useFakeTimers();
  let state = stageState('speech-1', { text: '早安' });
  let pending: Promise<unknown> | undefined;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => pending ?? state })));
  const onCue = vi.fn();
  const watcher = new SpeechMotionWatcher({ endpoint: 'http://127.0.0.1:18431', intervalMs: 100, cooldownMs: 200, onCue });
  watcher.start();
  await vi.advanceTimersByTimeAsync(100);
  expect(onCue).toHaveBeenCalledTimes(1);
  state = stageState('speech-2', { text: '好呀' });
  await vi.advanceTimersByTimeAsync(300);
  expect(onCue).toHaveBeenCalledTimes(1);
  let deliver: (payload: unknown) => void = () => {};
  pending = new Promise((resolve) => { deliver = resolve; });
  await vi.advanceTimersByTimeAsync(100);
  watcher.stop();
  deliver(stageState('speech-3', { text: '再见' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(onCue).toHaveBeenCalledTimes(1);
});

it('samples and executes jump_cheer and spin safely in idle actions', async () => {
  vi.useFakeTimers();
  const dry = makeBot({ onGround: true });
  expect(sampleIdleActions(dry.bot, { allowMovement: false }).candidates.some((c) => c.id === 'jump_cheer')).toBe(true);

  const wet = makeBot({ onGround: true, feetBlock: 'water' });
  expect(sampleIdleActions(wet.bot, { allowMovement: false }).candidates.some((c) => c.id === 'jump_cheer')).toBe(false);

  const stop = new AbortController();
  const running = executeIdleAction(dry.bot, 'jump_cheer', {}, stop.signal, {
    available: () => true,
    inventoryPreview: () => {},
  }).catch((e) => e);
  await vi.advanceTimersByTimeAsync(60);
  expect(dry.controls.jump).toBe(true);
  stop.abort('new task');
  expect(dry.controls.jump).toBe(false);
  const err = await running;
  expect(err?.name).toBe('AbortError');
});
