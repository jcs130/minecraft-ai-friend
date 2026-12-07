/** Opt-in profile rules for servers with several native worlds of the same dimension type. */
export interface ServerWorldRestriction {
  allowedWorlds: readonly string[];
  /** Only these explicitly configured worlds can trigger a return command. */
  returnFrom?: readonly string[];
  returnCommand?: string;
}

const WORLD_KEY = /^[a-z0-9_.-]+:[a-z0-9/._-]+$/u;
const COMMAND = /^\/[\w:-]+(?: [^\p{Cc}\p{Zl}\p{Zp}]+)?$/u;

function worldList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 32
    && value.every(key => typeof key === 'string' && key.length <= 256 && WORLD_KEY.test(key))
    && new Set(value).size === value.length;
}

export function validServerWorldRestriction(value: unknown): value is ServerWorldRestriction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rule = value as Partial<ServerWorldRestriction>;
  if (!worldList(rule.allowedWorlds)) return false;
  if (rule.returnFrom === undefined && rule.returnCommand === undefined) return true;
  return worldList(rule.returnFrom) && rule.returnFrom.every(key => !rule.allowedWorlds!.includes(key))
    && typeof rule.returnCommand === 'string' && rule.returnCommand.length <= 256 && COMMAND.test(rule.returnCommand);
}

export function worldRestrictionReason(rule: ServerWorldRestriction, key: string | null): string | null {
  if (!key) return '本服限制活动世界，尚未收到服务端的原生世界键，身体暂不活动。';
  return rule.allowedWorlds.includes(key) ? null
    : `当前世界 ${key} 不在本服允许的活动世界内，身体已停手，等服务端确认回到允许的世界再行动。`;
}

const CHECK_MS = 250;
const VERIFY_RETURN_MS = 6500;
const RETRY_SEND_MS = 1500;
const RETURN_DEADLINE_MS = 30_000;
const MAX_ATTEMPTS = 3;

type ReturnResult = 'waiting' | 'submitted' | 'retry' | 'rejected';
type GuardEvent = 'blocked' | 'restored' | 'command' | 'send-failed' | 'exhausted';
interface Visit {
  bot: object;
  /** Unknown packets never renew a failed command budget for the same visit. */
  lastKey: string | null;
  blocked: boolean;
  startedAt: number;
  attempts: number;
  nextAt: number;
  exhausted: boolean;
}

/** One bounded recovery sequence per observed visit and body connection. */
export class WorldReturnGuard {
  private visit: Visit | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: {
    rule: ServerWorldRestriction;
    read(): { bot: object; key: string | null } | null;
    stop(bot: object, reason: string): void;
    send(bot: object, command: string): ReturnResult;
    event(event: GuardEvent, key: string | null, attempts: number): void;
  }) {}

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.visit = null;
  }

  observe(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const current = this.options.read();
    if (!current) { this.clear(); return; }
    const { bot, key } = current;
    const { rule } = this.options;
    const reason = worldRestrictionReason(rule, key);
    const now = Date.now();
    if (!this.visit || this.visit.bot !== bot) {
      this.visit = { bot, lastKey: key, blocked: false, startedAt: now, attempts: 0, nextAt: now, exhausted: false };
    }
    const visit = this.visit;
    if (!reason) {
      const wasBlocked = visit.blocked;
      visit.blocked = false;
      visit.lastKey = key;
      if (wasBlocked) this.options.event('restored', key, visit.attempts);
      return;
    }
    const changed = key !== null && visit.lastKey !== key;
    if (!visit.blocked || changed) {
      visit.blocked = true;
      visit.lastKey = key ?? visit.lastKey;
      visit.startedAt = now;
      // Login and respawn update identity before the body receives its new position.
      visit.nextAt = now + 1;
      visit.attempts = 0;
      visit.exhausted = false;
      this.options.stop(bot, reason);
      this.options.event('blocked', key, 0);
    }
    if (!key || visit.exhausted || !rule.returnFrom?.includes(key) || !rule.returnCommand) return;
    if (now < visit.nextAt) { this.schedule(visit.nextAt - now); return; }
    if (visit.attempts >= MAX_ATTEMPTS || now - visit.startedAt >= RETURN_DEADLINE_MS) {
      this.exhaust(visit, key);
      return;
    }
    const result = this.options.send(bot, rule.returnCommand);
    const afterSend = this.options.read();
    if (this.visit !== visit || !visit.blocked || afterSend?.bot !== bot || afterSend.key !== key) return;
    if (result === 'waiting') { this.schedule(CHECK_MS); return; }
    visit.attempts++;
    if (result === 'submitted') this.options.event('command', key, visit.attempts);
    else this.options.event('send-failed', key, visit.attempts);
    if (result === 'rejected') { this.exhaust(visit, key); return; }
    const delay = result === 'submitted' ? VERIFY_RETURN_MS : RETRY_SEND_MS;
    visit.nextAt = now + delay;
    this.schedule(delay);
  }

  private exhaust(visit: Visit, key: string): void {
    visit.exhausted = true;
    this.options.event('exhausted', key, visit.attempts);
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => this.observe(), delay);
    this.timer.unref?.();
  }
}
