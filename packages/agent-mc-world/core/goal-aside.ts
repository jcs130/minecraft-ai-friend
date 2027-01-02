import { randomUUID } from 'node:crypto';

/** One explicitly authored reminder per scoped board. It has no slot, proof,
 * task, material reservation or right to start / supersede anything. */
export type GoalAside = { id: string; writtenAt: number; text: string; next: string };
export type AsideEdit = { kind: 'aside' } & (
  { clear: true; expectedId: string } |
  { text: string; next: string; expectedId?: string; clear?: never }
);
const LIFETIME = 24 * 60 * 60_000;
const idPattern = /^[0-9a-f]{16}$/u;
const validId = (id: unknown): id is string => typeof id === 'string' && idPattern.test(id);
const validLine = (s: unknown): s is string => typeof s === 'string' && !!s.trim() &&
  s.length <= 80 && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(s);

export const ASIDE_GUIDE = '独立小事可直接做。跨轮要记用 mc_goal {"aside":{"text":"打算","next":"下一步"}}，勿挪用旧槽。';
export const ASIDE_SCHEMA = {
  type: 'object', additionalProperties: false,
  description: '一条本世界临时打算，24h，到期不执行。写 text 和 next；改写或 clear:true 须带原 expectedId。无验收。',
  properties: {
    text: { type: 'string', minLength: 1, maxLength: 80 },
    next: { type: 'string', minLength: 1, maxLength: 80 },
    expectedId: { type: 'string', pattern: '^[0-9a-f]{16}$' },
    clear: { type: 'boolean', enum: [true] },
  },
} as const;

export function parseAside(value: unknown): AsideEdit | {error: string} {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const { text, next, expectedId, clear } = obj;
    const keys = Object.keys(obj);
    if (keys.length === 2 && clear === true && validId(expectedId))
      return { kind: 'aside', clear, expectedId };
    if (keys.every(key => ['text','next','expectedId'].includes(key)) &&
        (!Object.hasOwn(obj,'expectedId') || validId(expectedId)) && validLine(text) && validLine(next))
      return { kind: 'aside', text: text.trim(), next: next.trim(),
        ...(validId(expectedId) ? { expectedId } : {}) };
  }
  return {error:'aside 只写 text 和 next，各 1–80 字单行。改写带 expectedId，撤下只传 clear:true 与 expectedId。'};
}

/** An invalid optional note must never prevent recovery of the five projects. */
export function readAside(value: unknown, now: number): GoalAside | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { id, writtenAt, text, next } = value as Partial<GoalAside>;
  if (!validId(id) || !validLine(text) || !validLine(next) || typeof writtenAt !== 'number' ||
      !Number.isSafeInteger(writtenAt) || writtenAt < 0 || !Number.isFinite(now) ||
      now < writtenAt || now - writtenAt >= LIFETIME) return;
  return { id, writtenAt, text, next };
}

function short(s: string) {
  const chars = [...s];
  return chars.length > 38 ? chars.slice(0,37).join('') + '…' : s;
}

export function asideLine(value: GoalAside | undefined, now: number, detail = false): string {
  const note = readAside(value, now);
  if (!note) return '';
  return detail
    ? '临时打算（待核实，非进度）' + note.text + '。下一步 ' + note.next +
      '。到期 ' + new Date(note.writtenAt + LIFETIME).toISOString() + '；修改或撤下用 expectedId:"' + note.id + '"。'
    : '临时打算（待核实）' + short(note.text) + ' → ' + short(note.next);
}

export function editAside(table: {aside?: GoalAside}, op: AsideEdit, now: number, accepted?: () => void) {
  const current = readAside(table.aside, now);
  if (current && !op.clear && (!op.expectedId || current.id === op.expectedId)
      && current.text === op.text && current.next === op.next) {
    accepted?.();
    return '临时打算相同，未续期。' + asideLine(current, now, true);
  }
  if (op.expectedId !== current?.id)
    return '[mc_goal 失败] 临时打算已变化，未写入。' + (current
      ? asideLine(current, now, true) : '当前为空，需要时重新登记。');
  if (op.clear) {
    delete table.aside;
    accepted?.();
    return '撤下临时打算。未操作正式目标，未验收。';
  }
  table.aside = { id: randomUUID().replaceAll('-','').slice(0,16), writtenAt: now, text: op.text, next: op.next };
  accepted?.();
  return asideLine(table.aside, now, true) + '未改目标或启动任务。';
}

/** Only act on an explicit admission of reusing a full slot for other work.
 * No fuzzy comparison of subjects, names or coordinates. Normal project
 * replanning, e.g. taking another route to the same destination, stays open. */
export function repurposesSlot(reason: string, bound: boolean, proposed: string, prior: string) {
  const pressure = /(?:目标(?:板|槽|位)|槽位|目标格|五格|5格).{0,10}(?:用完|满|没空|不足)|(?:board|slots?).{0,12}(?:full|no room)/iu.test(reason);
  // The reason can mention capacity while only the new text names the
  // separate task. Do not veto continuing a project that used the same words.
  const secondary = /(?:候选|新增|另做|另行|顺带|额外|添加).{0,6}独立(?:测试|试验|项目|计划|目标|任务)|\b(?:new|separate) side task\b/iu;
  if (pressure && secondary.test(proposed) && !secondary.test(prior)) return true;
  const intent = reason.replace(/(?:不再|未曾|没有|不要|无需|不必|不|未)(?:挪用|另开|另起|借用|并入|并到)/gu,'');
  if (pressure && /(?:挪用|借用|腾出|另开|另起|并入|并到|塞进|独立(?:行程|项目|测试|试验|计划|目标|任务)|临时使用|合入原槽|unrelated|side task|repurpose)/iu.test(intent)) return true;
  return bound && /(?:改做|改成|换成|暂借|改为).{0,10}(?:独立|无关|临时目标|另一件|另一个目标)|repurpose.{0,16}unrelated/iu.test(reason);
}
