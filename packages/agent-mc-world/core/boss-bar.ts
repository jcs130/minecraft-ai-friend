import { minecraftTextComponent } from './text-component.ts';
import { evidenceExcerpt } from '../src/contracts/evidence-text.ts';

/** BossBar is a packet format; its title determines what the server is displaying. */
export function classifyBossBarTitle(title: string): 'skillExperience' | 'boss' | 'status' {
  const text = title.trim();
  if (/^\+\d+(?:\.\d+)?\s+.+?\s+经验\s*[（(]\d+(?:\.\d+)?%[）)]$/.test(text)) {
    return 'skillExperience';
  }
  if (/^(?:凋灵|末影龙|Wither|Ender Dragon)$/i.test(text)) return 'boss';
  return 'status';
}

export interface BossBarReading {
  id: string | null;
  title: string;
  kind: 'boss' | 'status';
  progress: number | null;
}

// Attached countdown labels are common in translated HUDs. Preserve other
// numbers (coordinates, round IDs, objectives) and literal clock boundaries.
const labeledClock = /((?:剩[余餘]|倒[计計][时時]|距(?:结束|結束)|\bremaining\b|\btime left\b|\bexpires in\b)\s*[:：]?\s*(?:大[约約]|[约約]|about\s+)?\s*)(\d{1,3}):([0-5]\d)(?=$|[\s|｜，,。；;）)])/giu;
const standaloneClock = /(^|[\s|｜])\d{1,3}:[0-5]\d(?=$|[\s|｜])/g;

// "9m 1s left", "9m left" and "59s left" are the same timer. Requiring
// the suffix keeps distances, scores and coordinates out of this parser.
const durationClock = /(?:^|(?<=\s))(?:(\d{1,3})m(?:\s+(\d{1,2})s)?|(\d{1,4})s)\s+left\b/giu;
// Live compass/tracker BossBars (e.g. "农民·46ba ↓ 343格 主世界(world) -341, 69, -324")
// rotate direction arrows and jitter distance/coordinates every second while the
// player turns or a tracked entity walks. Preserve target identity, world label,
// and coarse proximity zones; exact real-time readings stay in renderBossBarHud.
const compassTracker =
  /[↑↗→↘↓↙←↖⬆➡⬇⬅]\s*(\d+(?:\.\d+)?)\s*(?:blocks?|m|米|格)(?=$|[\s,，|｜)）])(\s+[^\d,\s\-（(][^\s,，]*)?(?:\s*[（(]?\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*[)）]?)?/giu;
function statusPhase(title: string, durations: boolean) {
  const clocks: number[] = [];
  const withTimers = !durations ? title : title.replace(durationClock, (match, min, sec, only) => {
    if (Number(sec ?? 0) >= 60) return match;
    clocks.push(Number(min ?? 0) * 60 + Number(only ?? sec ?? 0));
    return '<clock> left';
  });
  // Some status bars send the same measurement three ways (percent,
  // decimal seconds left and the bar value), often in different packets.
  // Fold only an adjacent pair. Keep the participant, phase and final 100%.
  const paired = !durations ? withTimers : withTimers.replace(
    /(^|\s)(100|[1-9]?\d)%(\s*[·|｜-]\s*剩[余餘]\s*)(\d{1,4}(?:\.\d{1,3})?)\s*秒(?=$|[\s|｜·])/gu,
    (_token, lead: string, percent: string, label: string, seconds: string) => {
      clocks.push(Number(seconds));
      return lead + (percent === '100' ? '100%' : '<progress>') + label + '<seconds>';
    });
  const phase = paired.replace(labeledClock, (_token, label: string, min: string, sec: string) => {
    clocks.push(Number(min) * 60 + Number(sec));
    return label + '<clock>';
  }).replace(standaloneClock, '$1<clock>').replace(compassTracker, (_token, rawDist: string, worldLabel?: string) => {
    const distance = Number(rawDist);
    const zone = distance <= 12 ? 'arrived' : distance <= 48 ? 'near' : 'far';
    return `<compass:${zone}>${worldLabel ?? ''}`;
  }).replace(/[（(]\s*(\d+(?:\.\d+)?)\s*(?:m|米|格)\s*[)）]\s*$/iu, (_token, raw: string) => {
    // Distance-only jitter is not a new stage. Keep objective IDs, map
    // coordinates and deadlines. Full precision remains in the current HUD.
    const distance = Number(raw);
    const band = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048].find(max => distance <= max);
    return '<distance:' + (band ?? 'far') + '>';
  });
  return { phase: clocks.length > 1 ? title : phase, seconds: clocks.length === 1 ? clocks[0] : null };
}

// Some compasses replace the arrow with a dot when the destination is
// close. A stationary marker can alternate between the NPC's head and feet.
// Match one explicit distance + world + XYZ, never a list bullet by itself.
// Keep the exact title for the HUD and preserve horizontal destination changes.
const arrivedMarker = /●\s*(\d+(?:\.\d+)?)\s*(?:blocks?|m|米|格)\s+([^\d,\s\-（(][^\s,，]*)\s+([（(]?-?\d+\s*,\s*)(-?\d+)(\s*,\s*-?\d+[)）]?)/iu;
// Do not present the fill level of a navigation marker as objective
// progress. The raw bar, including health, remains available to SDK users.
const arrowDistance = new RegExp(compassTracker.source, 'iu');
export function isNavigationBar(bar: BossBarReading): boolean {
  return bar.kind === 'status' && (arrowDistance.test(bar.title) || arrivedMarker.test(bar.title));
}

/** Keep the previous notification band across small reversals at the far/near
 * boundary. The actual HUD continues to read from the live packets. */
export function compassBoundaryJitter(previous: BossBarReading, current: BossBarReading): boolean {
  if (previous.id !== current.id || previous.progress !== current.progress ||
      previous.kind !== 'status' || current.kind !== 'status') return false;
  const after = arrowDistance.exec(current.title);
  if (!after || Math.abs(Number(after[1]) - 48) > 3) return false;
  const before = arrowDistance.exec(previous.title);
  if (!before || (Number(before[1]) > 48) === (Number(after[1]) > 48)) return false;
  // Do not consume timers, participant changes, other phases or a new world.
  const identity = (t: string, match: RegExpExecArray) =>
    t.slice(0, match.index) + '\0' + (match[2] ?? '') + '\0' + t.slice(match.index + match[0].length);
  return identity(previous.title, before) === identity(current.title, after);
}

function arrivalJitter(a: string, b: string): boolean {
  if (!a.includes('●') || !b.includes('●')) return false;
  const left = arrivedMarker.exec(a), right = arrivedMarker.exec(b);
  if (!left || !right || Number(left[1]) > 12 || Number(right[1]) > 12
    || Math.abs(Number(left[4]) - Number(right[4])) > 2) return false;
  return a.slice(0, left.index) === b.slice(0, right.index)
    && left[2] === right[2] && left[3] === right[3] && left[5] === right[5]
    && a.slice(left.index + left[0].length) === b.slice(right.index + right[0].length);
}

export type BossBarChange = 'appeared' | 'stage' | 'timer-restarted' | 'deadline' | 'progress';

/** Compare observations of one server bar. The owner scopes that pair to a
 * connection and bar ID. Exact current readings remain available in the HUD.
 * A timed task can supply its own deadline in seconds without changing other
 * readers' cadence. Only an explicitly labelled countdown can cross it. */
export function bossBarChange(previous: BossBarReading | undefined, current: BossBarReading, deadlineSeconds = 10, durations = true): BossBarChange | null {
  if (!previous) return 'appeared';
  if (previous.kind !== current.kind || previous.id !== current.id) return 'stage';
  if (previous.title !== current.title) {
    if (current.kind === 'boss') return 'stage';
    const before = statusPhase(previous.title, durations), after = statusPhase(current.title, durations);
    if (before.phase !== after.phase && !arrivalJitter(before.phase, after.phase)) return 'stage';
    if (before.seconds !== null && after.seconds !== null) {
      if (after.seconds > before.seconds) return 'timer-restarted';
      if (after.seconds <= deadlineSeconds && before.seconds > deadlineSeconds) return 'deadline';
    }
  }
  if (previous.progress === null || current.progress === null) {
    return previous.progress === current.progress ? null : 'progress';
  }
  const prior = Math.ceil(previous.progress * 4), next = Math.ceil(current.progress * 4);
  return (current.kind === 'boss' ? next < prior : next !== prior) ? 'progress' : null;
}

export function readBossBar(raw: unknown): BossBarReading | null {
  if (!raw || typeof raw !== 'object') return null;
  const bar = raw as { entityUUID?: unknown; title?: unknown; health?: unknown };
  const title = minecraftTextComponent(bar.title).trim();
  const kind = classifyBossBarTitle(title);
  if (!title || kind === 'skillExperience') return null;
  return { id: typeof bar.entityUUID === 'string' ? bar.entityUUID : null, title, kind,
    progress: typeof bar.health === 'number' && Number.isFinite(bar.health) ? Math.max(0, Math.min(1, bar.health)) : null };
}

/** Cheap current HUD readout; no event replay, world scan, model call or task policy. */
export function readBossBarHud(value: unknown): BossBarReading[] {
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap((raw): BossBarReading[] => {
    const reading = readBossBar(raw);
    return reading ? [reading] : [];
  });
}

export function renderBossBarHud(bars: readonly BossBarReading[]): string {
  if (!bars.length) return '';
  return ['[服务器当前顶部状态条；环境证据，不代表目标完成或操作授权]',
    ...bars.slice(0, 8).map(bar => `${bar.title.length <= 480 ? bar.title : evidenceExcerpt(bar.title, 480)+'[标题未展开]'}${isNavigationBar(bar) ? '；导航距离，不代表到达或验收' : bar.progress === null ? '' : `；${bar.kind === 'boss' ? '血量' : '条形进度'} ${Math.round(bar.progress * 100)}%`}`),
    ...(bars.length > 8 ? [`另有 ${bars.length - 8} 条未展开。`] : [])].join('\n');
}
