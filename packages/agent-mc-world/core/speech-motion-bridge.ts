import type { IdleActionId } from './idle-actions.ts';
import type { IdleBehaviorCandidate } from './idle-behavior.ts';

export interface SpeechMotionCue {
  actionId?: string;
  text?: string;
  expressionWeights?: Record<string, number>;
  bodyClip?: string;
  singing?: boolean;
}

const CANDIDATE_PREFERENCE = {
  greeting: ['wave_twice', 'wave', 'crouch_twice', 'look_player'] as const,
  celebrate: ['jump_cheer', 'crouch_twice', 'nod_twice', 'spin'] as const,
  agree: ['nod_twice', 'nod'] as const,
  disagree: ['shake_head'] as const,
  surprise: ['scan', 'look_left', 'look_right'] as const,
  shyOrSad: ['crouch', 'look_ground'] as const,
  singing: ['nod_twice', 'crouch_twice', 'spin'] as const,
};

function pickFirst(
  order: readonly IdleActionId[],
  available: ReadonlySet<string>,
): IdleActionId | null {
  for (const id of order) {
    if (available.has(id)) return id;
  }
  return null;
}

/** Map a live speech/music/chat cue to an already-safe candidate idle micro-motion. */
export function pickSpeechIdleAction(
  cue: SpeechMotionCue,
  candidates: readonly IdleBehaviorCandidate[],
): IdleActionId | null {
  if (!candidates.length) return null;
  const available = new Set(candidates.map((c) => c.id));
  const text = String(cue.text ?? '');
  const clip = String(cue.bodyClip ?? '').toLowerCase();
  const weights = cue.expressionWeights ?? {};

  if (cue.singing) {
    return pickFirst(CANDIDATE_PREFERENCE.singing, available);
  }
  if (
    /wave|greeting/i.test(clip) ||
    /(?:你好|哈喽|早安|晚安|拜拜|再见|欢迎|回头见)/.test(text)
  ) {
    return pickFirst(CANDIDATE_PREFERENCE.greeting, available)
      ?? pickFirst(CANDIDATE_PREFERENCE.celebrate, available);
  }
  if (
    /clap|cheer/i.test(clip) ||
    /\[(?:laughs?|excited|轻笑|开心|兴奋)\]/i.test(text) ||
    Number(weights.happy ?? 0) >= 0.55 ||
    Number(weights.joy ?? 0) >= 0.55 ||
    /(?:太棒了|太好了|挖到|耶[！!~～]|哈哈|嘿嘿)/.test(text)
  ) {
    return pickFirst(CANDIDATE_PREFERENCE.celebrate, available);
  }
  if (
    /look-around|startle/i.test(clip) ||
    /\[(?:surprised|惊喜|惊讶|panicked)\]/i.test(text) ||
    Number(weights.surprised ?? 0) >= 0.55 ||
    /^(?:咦|哇啊?)[？?！!~～]?/.test(text.trim())
  ) {
    return pickFirst(CANDIDATE_PREFERENCE.surprise, available);
  }
  if (
    /(?:shake_head)/i.test(clip) ||
    /(?:才没有|不要|不行|算了|不对吧|哪有)/.test(text)
  ) {
    return pickFirst(CANDIDATE_PREFERENCE.disagree, available);
  }
  if (
    /\bnod\b/i.test(clip) ||
    /(?:^|[，,\s])(?:好呀|好滴|嗯嗯|没问题|收到|对对|没错)/.test(text)
  ) {
    return pickFirst(CANDIDATE_PREFERENCE.agree, available);
  }
  if (
    /\[(?:sighs?|whisper|softly|小声|叹气)\]/i.test(text) ||
    Number(weights.sad ?? 0) >= 0.55 ||
    Number(weights.shy ?? 0) >= 0.55 ||
    /(?:不好意思|抱歉|完蛋|惨了|好累)/.test(text)
  ) {
    return pickFirst(CANDIDATE_PREFERENCE.shyOrSad, available);
  }
  return null;
}

/** Extract current playing speech or music cue from an avatar-stage `/api/state` payload. */
export function extractAvatarStageCue(state: unknown, sourceId?: string): SpeechMotionCue | null {
  if (!state || typeof state !== 'object') return null;
  const row = state as Record<string, unknown>;
  if (row.protocol !== 'avatar-stage/1' || row.stopped === true) return null;
  const avatar = row.activeAvatar as Record<string, unknown> | undefined;
  const avatarId = avatar?.id;
  if (typeof row.foreground !== 'string' || !row.foreground || typeof row.audioOwner !== 'string' || !row.audioOwner
    || typeof avatarId !== 'string' || !avatarId || (sourceId && avatarId !== sourceId)) {
    return null;
  }
  const actions = Array.isArray(row.actions) ? (row.actions as Record<string, unknown>[]) : [];
  const fg = actions.find((a) => a?.id === row.foreground);
  const evidence = fg?.evidence as Record<string, unknown> | undefined;
  if (!fg || fg.status !== 'playing' || evidence?.status !== 'playing' || evidence.eventId !== fg.id
    || fg.avatarId !== avatarId || evidence.avatarId !== avatarId || evidence.role !== 'broadcast'
    || evidence.sessionId !== row.audioOwner || (avatar?.sha256 && evidence.avatarSha256 !== avatar.sha256)
    || !['speech', 'music-play'].includes(String(fg.kind))) {
    return null;
  }
  const cmd = (fg.command ?? {}) as Record<string, unknown>;
  if (cmd.scope === 'preview' || (cmd.targetSession && cmd.targetSession !== row.audioOwner)) return null;
  // The stage exposes actual lyric/voice sources. Instrumental BGM has none.
  const singing = fg.kind === 'music-play';
  if (singing && cmd.mouthSource !== 'vocal' && cmd.mouthSource !== 'timed-lyrics') return null;
  const pres = [...actions]
    .reverse()
    .find(
      (a) =>
        a?.kind === 'presentation' &&
        (!a.avatarId || a.avatarId === avatarId) &&
        (a.command as Record<string, unknown> | undefined)?.scope !== 'preview' &&
        (!(a.command as Record<string, unknown> | undefined)?.targetSession ||
          (a.command as Record<string, unknown>).targetSession === row.audioOwner) &&
        (a.command as Record<string, unknown> | undefined)?.audioActionId === fg.id &&
        ['queued', 'playing'].includes(String(a.status)),
    );
  const presCmd = (pres?.command ?? {}) as Record<string, unknown>;
  return {
    actionId: row.foreground,
    text: typeof cmd.text === 'string' ? cmd.text : undefined,
    expressionWeights:
      presCmd.expressionWeights && typeof presCmd.expressionWeights === 'object'
        ? (presCmd.expressionWeights as Record<string, number>)
        : undefined,
    bodyClip: typeof presCmd.bodyClip === 'string' ? presCmd.bodyClip : undefined,
    singing,
  };
}

/** Optional non-blocking poller that mirrors avatar-stage speech cues into idle MC micro-motions. */
export class SpeechMotionWatcher {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private lastActionId: string | null = null;
  private lastTriggeredAt = 0;

  constructor(
    private readonly options: {
      endpoint: string;
      sourceId?: string | (() => string | undefined);
      intervalMs?: number;
      cooldownMs?: number;
      onCue: (cue: SpeechMotionCue) => void;
    },
  ) {}

  start(): void {
    if (this.timer || this.controller.signal.aborted) return;
    let url: URL;
    try {
      url = new URL('/api/state', this.options.endpoint);
    } catch {
      return;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;

    const tick = async (): Promise<void> => {
      if (this.polling || this.controller.signal.aborted) return;
      this.polling = true;
      try {
        const res = await fetch(url, {
          redirect: 'error',
          signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(1200)]),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (this.controller.signal.aborted) return;
        const source = this.options.sourceId;
        const sourceId = typeof source === 'function' ? source() : source;
        if (typeof source === 'function' && !sourceId) return;
        const cue = extractAvatarStageCue(data, sourceId);
        if (!cue?.actionId || cue.actionId === this.lastActionId) return;
        this.lastActionId = cue.actionId;
        const now = Date.now();
        if (now - this.lastTriggeredAt < (this.options.cooldownMs ?? 6000)) return;
        this.lastTriggeredAt = now;
        this.options.onCue(cue);
      } catch {
        // An optional stage outage must leave game actions unaffected.
      } finally {
        this.polling = false;
      }
    };

    this.timer = setInterval(() => void tick(), this.options.intervalMs ?? 650);
    this.timer.unref?.();
  }

  stop(): void {
    this.controller.abort();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
