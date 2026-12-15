/**
 * Named Minecraft server profiles for one world instance.
 *
 * A world section may list several servers under `servers` and pick one with `server`
 * (or the `AGENT_MC_SERVER` environment variable, which wins for a single process start).
 * The selected profile's connection fields replace the section's top-level ones before the
 * engine starts, so every existing consumer keeps reading `cfg.host`, `cfg.version`, ...
 * Profiles never contain secrets: accounts point at a login-config file whose entries
 * reference environment variables or private credential files.
 *
 * Switching servers is a connection change: write `worlds.<id>.server` (config file or the
 * host config API) and restart the world. Nothing here connects anywhere.
 */

import type { MinecraftKnowledgeConfig } from './reference-index.ts';
import { validateServerGuide, type MinecraftServerGuide } from './server-guide.ts';
import type { ProximityVoiceConfig } from './proximity-voice-lane.ts';
import type { SimpleVoiceChatConfig } from './simple-voice-chat-lane.ts';
import { viewerServerAddressError } from './viewer-server-join.ts';
import { validServerWorldRestriction, type ServerWorldRestriction } from './world-restriction.ts';

/** Trusted operator describes one exact right-click sale. Never infer a grant from a book or chat. */
export interface SingleSaleRule {
  username: string;
  command: string;
  title: string;
  slot: number;
  item: string;
  unitPrice: string;
  keep: number;
  currency: '金币' | '游戏币' | 'coins';
  marker: string;
  lore: string[];
}

export function validSingleSale(r: SingleSaleRule | undefined): r is SingleSaleRule {
  return !!r && typeof r.username === 'string' && /^[\w]{1,16}$/.test(r.username)
    && typeof r.command === 'string' && /^\/[a-z0-9_:-]{1,48}$/.test(r.command)
    && typeof r.title === 'string' && !!r.title.trim() && r.title.length <= 80
    && Number.isInteger(r.slot) && r.slot >= 0 && r.slot < 54
    && typeof r.item === 'string' && /^[a-z0-9_]{1,64}$/.test(r.item)
    && typeof r.unitPrice === 'string' && /^\d{1,8}(?:\.\d{1,4})?$/.test(r.unitPrice) && Number(r.unitPrice) > 0
    && Number.isSafeInteger(r.keep) && r.keep >= 0
    && ['金币', '游戏币', 'coins'].includes(r.currency)
    && typeof r.marker === 'string' && /^[\w:.-]{1,48}$/.test(r.marker)
    && Array.isArray(r.lore) && r.lore.length >= 2 && r.lore.length <= 20
    && r.lore.every(line => typeof line === 'string' && !!line.trim() && line.length <= 120)
    && r.lore.filter(line => /\{price\}\s*\{currency\}/u.test(line)).length === 1
    && r.lore.filter(line => /^(?:右键(?:点击)?(?:出售|卖出)1个|rightclick[:=-]?sell1(?:item)?)$/i.test(line.replace(/[\s-]/g, ''))).length === 1
    && !r.lore.some(line => !/shift|潜行/i.test(line) && /右键|right[ -]*click/i.test(line) && /买|购买|支付|buy|pay/i.test(line))
    && !/点券|充值|人民币|现金|付费|美元|元\/|\p{Sc}|usd|cny|rmb|cash|premium|credit/iu.test([r.title, ...r.lore].join(' '));
}

/** Per-server conduct rules; enforcement of chat/commands lives in installServerChatPolicy. */
export interface ServerSafetyRules {
  /** Optional, account-specific permission for one quoted right-click sale of surplus plain stock. */
  singleSale?: SingleSaleRule;
  /** Ordinary public chat. Default true. */
  publicChat?: boolean;
  chat?: { minIntervalMs?: number; perMinute?: number; dedupMs?: number; maxChars?: number };
  /**
   * `all` = any player command except `block`; `allowlist` = only `allow` (+ auth commands).
   * Commands are compared by their first word without namespace, lower case.
   */
  commands?: { mode?: 'all' | 'allowlist'; allow?: string[]; block?: string[]; minIntervalMs?: number };
  /** Private messages (/msg, /tell, /r ...). Default true; extensions may still gate them. */
  privateMessages?: boolean;
  /** No dig/place inside these circles (e.g. the public spawn). `world` limits it to one native world key. */
  protectedCircles?: Array<{ name?: string; x: number; z: number; r: number; world?: string }>;
  /** Hints for deployment structure guards (ownership-based protection). */
  structureGuard?: { enabled?: boolean; radius?: number; relaxedWorlds?: string[] };
  /** Stop mining/pathing when the server or an admin warns (merged into miningLimits). Default true. */
  stopOnWarning?: boolean;
  warningKeywords?: string[];
  /** Trusted native world keys in which this profile is allowed to act. */
  worldRestriction?: ServerWorldRestriction;
}

/** Account rules checked by validateServerProfile; they never touch credentials. */
export interface ServerAccountRules { usernamePrefix?: string; maxLength?: number; avoidNames?: string[] }

export interface MinecraftServerProfile {
  label?: string;
  host: string;
  port?: number;
  version?: string;
  username?: string;
  auth?: 'offline' | 'microsoft';
  /** Login-config file (AuthMe etc.); it references env vars or private files, never inline passwords. */
  loginConfigFile?: string;
  loginConfirmation?: 'plugin' | 'mc-auth-success';
  fakeHost?: string;
  publicDnsFallback?: boolean;
  connectAddresses?: string[];
  dohResolvers?: string[];
  connectTimeoutMs?: number;
  reconnectMode?: 'bounded' | 'persistent';
  maxReconnectAttempts?: number;
  viewerAssetsDir?: string;
  /** Public spectator join address. Empty uses the configured public host, off hides it. */
  viewerServerAddress?: string;
  escapeCommand?: string;
  proximityVoice?: ProximityVoiceConfig;
  simpleVoiceChat?: SimpleVoiceChatConfig;
  guide?: MinecraftServerGuide;
  account?: ServerAccountRules;
  safety?: ServerSafetyRules;
  /** false = config-only entry: it can be validated and listed, but applyServerProfile refuses to select it. */
  selectable?: boolean;
  notes?: string;
}

export interface ServerProfileSection {
  username?: string;
  server?: string;
  servers?: Record<string, MinecraftServerProfile>;
}

/**
 * Keys that belong to one server only. When a profile is selected and does not set them, the
 * section's values are NOT inherited (a pinned IP or SNI host of server A must never be dialed for
 * server B): port falls back to 25565, version to 'auto', fakeHost/connectAddresses are cleared.
 * Account (username/auth/loginConfigFile) and transport tuning (DoH, timeouts, viewer assets) inherit.
 */
export const SERVER_SPECIFIC_DEFAULTS: Readonly<Record<string, unknown>> = Object.freeze({
  port: 25565, version: 'auto', fakeHost: undefined, connectAddresses: undefined, loginConfirmation: 'plugin',
  escapeCommand: '', proximityVoice: undefined, simpleVoiceChat: undefined, viewerServerAddress: '',
});

/** Connection keys a profile may override on the world section. */
export const SERVER_PROFILE_FIELDS = [
  'host', 'port', 'version', 'username', 'auth', 'loginConfigFile', 'loginConfirmation', 'fakeHost', 'publicDnsFallback',
  'connectAddresses', 'dohResolvers', 'connectTimeoutMs', 'reconnectMode', 'maxReconnectAttempts', 'viewerAssetsDir', 'escapeCommand',
  'proximityVoice', 'simpleVoiceChat', 'viewerServerAddress',
] as const;

const SECRET_KEYS = /^(password|passwd|pwd|secret|token|credential|credentials)$/i;
export const SERVER_ENV = 'AGENT_MC_SERVER';

export function validateServerProfile(id: string, profile: MinecraftServerProfile): string[] {
  const errors: string[] = [];
  if (!profile || typeof profile !== 'object') return [`${id}: profile must be an object`];
  if (typeof profile.host !== 'string' || !profile.host.trim()) errors.push(`${id}: host is required`);
  if (profile.port !== undefined && !(Number.isInteger(profile.port) && profile.port > 0 && profile.port < 65536)) errors.push(`${id}: port must be 1..65535`);
  const viewerAddressError = viewerServerAddressError(profile.viewerServerAddress);
  if (viewerAddressError) errors.push(`${id}: ${viewerAddressError}`);
  for (const key of Object.keys(profile)) if (SECRET_KEYS.test(key)) errors.push(`${id}: "${key}" is not allowed; reference a login-config file instead`);
  if (profile.loginConfirmation !== undefined && !['plugin', 'mc-auth-success'].includes(profile.loginConfirmation)) errors.push(`${id}: loginConfirmation must be plugin or mc-auth-success`);
  if (profile.reconnectMode !== undefined && profile.reconnectMode !== 'bounded' && profile.reconnectMode !== 'persistent')
    errors.push(`${id}: reconnectMode must be bounded or persistent`);
  if (profile.guide !== undefined && !validateServerGuide(profile.guide, id)) errors.push(`${id}: invalid guide or guide belongs to a different server profile`);
  if (profile.escapeCommand !== undefined && (typeof profile.escapeCommand !== 'string'
    || (profile.escapeCommand !== '' && !/^\/[\w:-]+(?: [^\r\n]+)?$/.test(profile.escapeCommand)))) {
    errors.push(`${id}: escapeCommand must be empty or a single player command`);
  }
  const name = profile.username ?? '';
  const rules = profile.account ?? {};
  if (name) {
    const max = rules.maxLength ?? 16;
    if ([...name].length > max) errors.push(`${id}: username longer than ${max}`);
    if (!/^[A-Za-z0-9_]+$/.test(name)) errors.push(`${id}: username may only use letters, digits and _`);
    if (rules.usernamePrefix && !name.startsWith(rules.usernamePrefix)) errors.push(`${id}: username must start with ${rules.usernamePrefix}`);
    const lower = name.toLowerCase();
    for (const avoid of rules.avoidNames ?? []) if (avoid && lower === avoid.toLowerCase()) errors.push(`${id}: username ${name} is reserved on this server`);
  }
  const safety = profile.safety;
  if (safety?.singleSale !== undefined && !validSingleSale(safety.singleSale)) errors.push(`${id}: invalid safety.singleSale rule`);
  if (safety?.worldRestriction !== undefined && !validServerWorldRestriction(safety.worldRestriction))
    errors.push(`${id}: worldRestriction requires distinct native world keys and, when configured, one single-line return command for explicitly forbidden worlds`);
  for (const c of safety?.protectedCircles ?? []) {
    if (![c?.x, c?.z, c?.r].every((n) => typeof n === 'number' && Number.isFinite(n)) || c.r <= 0) errors.push(`${id}: protectedCircles need finite x, z and r > 0`);
  }
  return errors;
}

/** The selected profile id, or null when the section has no profiles. */
export function selectedServerId(section: ServerProfileSection, env: Record<string, string | undefined> = process.env): string | null {
  const pick = (env[SERVER_ENV] ?? '').trim() || (section.server ?? '').trim();
  return pick || null;
}

/**
 * Overlay the selected profile on a copy of the section.
 * Adds `activeServer` and `serverSafety`; throws on an unknown, unselectable or invalid profile.
 */
export function applyServerProfile<T extends object>(section: T, env: Record<string, string | undefined> = process.env):
  T & { activeServer?: string; serverSafety?: ServerSafetyRules } {
  const s = section as T & ServerProfileSection & Record<string, unknown>;
  // Mounted sections cross the body-process boundary without the profile registry.
  if (s.servers === undefined && typeof s.activeServer === 'string' && s.activeServer && s.activeServer === s.server) {
    return section as T & { activeServer?: string; serverSafety?: ServerSafetyRules };
  }
  const id = selectedServerId(s, env);
  if (id === null) return section as T & { activeServer?: string; serverSafety?: ServerSafetyRules };
  const profile = s.servers && Object.hasOwn(s.servers, id) ? s.servers[id] : undefined;
  if (!profile) throw new Error(`Unknown Minecraft server profile "${id}" (known: ${Object.keys(s.servers ?? {}).join(', ')})`);
  if (profile.selectable === false) throw new Error(`Minecraft server profile "${id}" is config-only (selectable: false)`);
  const errors = validateServerProfile(id, { ...profile, username: profile.username ?? (s.username as string | undefined) });
  if (errors.length) throw new Error(`Invalid Minecraft server profile: ${errors.join('; ')}`);
  const out: Record<string, unknown> = { ...(s as Record<string, unknown>), activeServer: id };
  for (const [key, value] of Object.entries(SERVER_SPECIFIC_DEFAULTS)) {
    if (value === undefined) delete out[key]; else out[key] = value;
  }
  for (const key of SERVER_PROFILE_FIELDS) if (profile[key] !== undefined) out[key] = structuredClone(profile[key]);
  const baseSvc = s.simpleVoiceChat as SimpleVoiceChatConfig | undefined;
  if (profile.simpleVoiceChat !== undefined) {
    const outSvc = out.simpleVoiceChat as SimpleVoiceChatConfig;
    if (outSvc.mode !== 'off' && (outSvc.enabled || outSvc.mode === 'auto') && baseSvc) {
      if (outSvc.asr === undefined && baseSvc.asr !== undefined) outSvc.asr = structuredClone(baseSvc.asr);
      if (!outSvc.officialJar && baseSvc.officialJar) outSvc.officialJar = baseSvc.officialJar;
      if (!outSvc.javaPath && baseSvc.javaPath) outSvc.javaPath = baseSvc.javaPath;
      if (outSvc.transcriptionEndpoint === undefined && baseSvc.transcriptionEndpoint !== undefined) outSvc.transcriptionEndpoint = baseSvc.transcriptionEndpoint;
      if (outSvc.publicChatArtifactUrl === undefined && baseSvc.publicChatArtifactUrl !== undefined) outSvc.publicChatArtifactUrl = baseSvc.publicChatArtifactUrl;
      if (outSvc.viewerAudio === undefined && baseSvc.viewerAudio !== undefined) outSvc.viewerAudio = baseSvc.viewerAudio;
      if (outSvc.speechFloor === undefined && baseSvc.speechFloor !== undefined) outSvc.speechFloor = structuredClone(baseSvc.speechFloor);
    }
  } else if (baseSvc?.mode === 'auto' && baseSvc.enabled !== false) {
    const inherited = structuredClone(baseSvc);
    delete inherited.udpPort;
    out.simpleVoiceChat = inherited;
  }
  out.viewerServerTitle = profile.label;
  const knowledge = { ...(s.knowledge as MinecraftKnowledgeConfig | undefined) };
  delete knowledge.server;
  if (profile.guide) knowledge.server = structuredClone(profile.guide);
  if (Object.keys(knowledge).length) out.knowledge = knowledge;
  else delete out.knowledge;
  if (profile.safety) {
    out.serverSafety = structuredClone(profile.safety);
    const ml = { ...((s as Record<string, unknown>).miningLimits as Record<string, unknown> | undefined) };
    if (profile.safety.stopOnWarning !== false) ml.hardStopOnWarning = true;
    if (profile.safety.warningKeywords?.length) {
      const base = Array.isArray(ml.warningKeywords) ? ml.warningKeywords as string[] : [];
      ml.warningKeywords = [...new Set([...base, ...profile.safety.warningKeywords])];
    }
    out.miningLimits = ml;
  } else {
    delete out.serverSafety;
  }
  return out as T & { activeServer?: string; serverSafety?: ServerSafetyRules };
}

/** Bind one connection before creating its body, SDK or MCP facade. Unrelated host options stay live. */
export function mountServerProfile<T extends object>(section: T): T & { activeServer?: string } {
  const resolved = applyServerProfile(section);
  if (resolved === section) return section;
  const pinned = new Set<PropertyKey>([...SERVER_PROFILE_FIELDS, 'activeServer', 'serverSafety', 'knowledge',
    'miningLimits', 'server', 'servers', 'viewerServerTitle']);
  return new Proxy({ ...resolved, server: resolved.activeServer, servers: undefined }, {
    get: (target, key, receiver) => pinned.has(key) ? Reflect.get(target, key, receiver) : Reflect.get(section, key),
  });
}

/** Secret-free listing for consoles/APIs. */
export function describeServerProfiles(section: ServerProfileSection, env: Record<string, string | undefined> = process.env) {
  const active = selectedServerId(section, env);
  return Object.entries(section.servers ?? {}).map(([id, p]) => ({
    id, label: p.label ?? id, host: p.host, port: p.port ?? 25565, version: p.version ?? null,
    username: p.username ?? section.username ?? null, selectable: p.selectable !== false, active: id === active,
    publicChat: p.safety?.publicChat !== false, errors: validateServerProfile(id, { ...p, username: p.username ?? section.username }),
  }));
}

const AUTH_COMMANDS = new Set(['login', 'l', 'register', 'reg']);
const PRIVATE_COMMANDS = new Set(['msg', 'tell', 'w', 'whisper', 'pm', 'reply', 'r', 'm', 't']);
const commandPacingTrackers = new WeakMap<object, () => number>();
interface PacingSlot { start(): void }
const commandQueues = new WeakMap<object, Set<PacingSlot>>();

export function commandPacingWaitMs(target: object | null | undefined): number {
  return target ? commandPacingTrackers.get(target)?.() ?? 0 : 0;
}

export function needsCommandPacingWait(target: object | null | undefined): boolean {
  return !!target && (commandQueues.has(target) || commandPacingWaitMs(target) > 0);
}

/** FIFO for synchronous dispatch only. The deadline includes time behind other callers.
 * Callers must revalidate connection and intent before writing, never replay an uncertain write.
 * A returned response promise is adopted without occupying the sending slot. */
export function withCommandPacing<T>(
  target: object, signal: AbortSignal | undefined, run: () => T | Promise<T>, maxWaitMs = 2_500,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal?.throwIfAborted();
    if (!Number.isFinite(maxWaitMs) || maxWaitMs < 0) throw new RangeError('Invalid command pacing deadline');
    const deadline = Date.now() + maxWaitMs;
    const queue = commandQueues.get(target) ?? new Set<PacingSlot>();
    commandQueues.set(target, queue);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      const first = queue.values().next().value === slot;
      queue.delete(slot);
      if (!queue.size) commandQueues.delete(target);
      else if (first) queueMicrotask(() => queue.values().next().value?.start());
    };
    const abort = () => { release(); reject(signal?.reason ?? new Error('Aborted')); };
    const timeout = () => { release(); reject(new Error('LOCAL_COMMAND_TIMEOUT: 命令排队超时，未发送。')); };
    const slot: PacingSlot = { start() {
      clearTimeout(timer);
      if (signal?.aborted) return abort();
      const remaining = deadline - Date.now();
      if (remaining < 0) return timeout();
      // Synchronous reflexes can legitimately send while this slot is sleeping.
      const wait = commandPacingWaitMs(target);
      if (wait > 0) {
        if (wait > remaining) return timeout();
        timer = setTimeout(slot.start, wait);
        return;
      }
      signal?.removeEventListener('abort', abort);
      try { resolve(run()); } catch (error) { reject(error); } finally { release(); }
    } };
    queue.add(slot);
    signal?.addEventListener('abort', abort, { once: true });
    if (queue.size === 1) slot.start();
    else timer = setTimeout(timeout, maxWaitMs);
  });
}

/**
 * Wrap bot.chat with the server's chat/command rules. Refusals throw `LOCAL_*` errors before
 * anything is sent, so callers can tell them from server replies. Auth commands always pass.
 */
export function installServerChatPolicy(
  bot: { chat: (message: string, ...rest: unknown[]) => unknown },
  rules: ServerSafetyRules | null | undefined,
  now: () => number = Date.now,
  commandAdmission?: (command:string) => string|null,
  commandSubmitted?: (command:string) => void,
): void {
  if (!rules) return;
  const inner = bot.chat.bind(bot);
  const chatRule = { minIntervalMs: 2_000, perMinute: 8, dedupMs: 60_000, maxChars: 200, ...rules.chat };
  const cmdRule = { mode: 'all' as const, allow: [] as string[], block: [] as string[], minIntervalMs: 1_000, ...rules.commands };
  const allow = new Set(cmdRule.allow.map((c) => c.toLowerCase()));
  const block = new Set(cmdRule.block.map((c) => c.toLowerCase()));
  const sent: number[] = [];
  const recent = new Map<string, number>();
  let lastCommand = -Infinity;
  commandPacingTrackers.set(bot, () => {
    if (cmdRule.minIntervalMs <= 0) return 0;
    return Math.max(0, cmdRule.minIntervalMs - (now() - lastCommand));
  });
  bot.chat = (message: string, ...rest: unknown[]) => {
    const text = String(message).trim();
    const t = now();
    if (text.startsWith('/')) {
      const words = text.slice(1).split(/\s+/);
      const cmd = (words[0] ?? '').split(':').pop()!.toLowerCase();
      const full = text.slice(1).toLowerCase().replace(/\s+/g, ' ');
      if (AUTH_COMMANDS.has(cmd)) return inner(message, ...rest);
      if (block.has(cmd) || block.has(full)) throw new Error(`LOCAL_COMMAND_BLOCKED: /${cmd} 在当前服务器配置里被禁用；这次没发出。`);
      if (cmdRule.mode === 'allowlist' && !allow.has(cmd) && !allow.has(full)) {
        throw new Error(`LOCAL_COMMAND_NOT_ALLOWED: 当前服务器只允许这些命令：${[...allow].join('、') || '（无）'}；/${cmd} 没发出。`);
      }
      if (rules.privateMessages === false && PRIVATE_COMMANDS.has(cmd)) throw new Error(`LOCAL_PRIVATE_MESSAGE_DISABLED: 当前服务器配置不发私聊；/${cmd} 没发出。`);
      if (t - lastCommand < cmdRule.minIntervalMs) throw new Error(`LOCAL_COMMAND_PACING: 两条命令至少间隔 ${Math.ceil(cmdRule.minIntervalMs / 1000)} 秒；这次没发出。`);
      const denied = commandAdmission?.(text);
      if (denied) throw new Error('LOCAL_COMMAND_BLOCKED: '+denied);
      lastCommand = t;
      const sent = inner(message, ...rest);
      // This is a local submission only. Diagnostics cannot turn it into a retry.
      try { commandSubmitted?.(text); } catch {}
      return sent;
    }
    if (rules.publicChat === false) throw new Error('LOCAL_PUBLIC_CHAT_DISABLED: 当前服务器配置不在公屏说话；这次没发出。');
    if ([...text].length > chatRule.maxChars) throw new Error(`LOCAL_CHAT_TOO_LONG: 一句最多 ${chatRule.maxChars} 个字；这次没发出。`);
    while (sent.length && t - sent[0] > 60_000) sent.shift();
    if (sent.length && t - sent[sent.length - 1] < chatRule.minIntervalMs) throw new Error(`LOCAL_CHAT_PACING: 两句话至少间隔 ${Math.ceil(chatRule.minIntervalMs / 1000)} 秒（防刷屏）；这次没发出。`);
    if (sent.length >= chatRule.perMinute) throw new Error(`LOCAL_CHAT_PACING: 一分钟最多 ${chatRule.perMinute} 句（防刷屏）；这次没发出。`);
    const key = text.replace(/\s+/g, '');
    if (chatRule.dedupMs > 0 && t - (recent.get(key) ?? -Infinity) < chatRule.dedupMs) throw new Error(`LOCAL_CHAT_DEDUP: 同一句话 ${Math.round(chatRule.dedupMs / 1000)} 秒内已经说过；这次没发出。`);
    sent.push(t); recent.set(key, t);
    if (recent.size > 64) recent.delete(recent.keys().next().value as string);
    return inner(message, ...rest);
  };
}

/** Is a block position inside one of the profile's protected circles? */
export function insideProtectedCircle(rules: ServerSafetyRules | null | undefined, x: number, z: number, worldKey: string | null = null): string | null {
  for (const c of rules?.protectedCircles ?? []) {
    if (c.world && worldKey && c.world !== worldKey) continue;
    if (Math.hypot(x - c.x, z - c.z) < c.r) return c.name ?? `(${c.x}, ${c.z}) r=${c.r}`;
  }
  return null;
}
