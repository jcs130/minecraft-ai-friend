import type { ObservedEffect } from '../src/contracts/observed-effect.ts';
import type { RecoveryInput, RideEvidence } from './recovery-input.ts';
import { normalizeDimension } from './escape.ts';
import { isPlainBoatEntityName } from './boat-entities.ts';

/** Read-only projection of this connection's map-local terminal ring. No task
 * text, event payload, player chat or inventory is copied into the notebook. */
interface Step {
  step: number;
  skill?: string;
  outcome: string;
  observedEffect?: ObservedEffect;
  practiceInput?: RecoveryInput;
  rideEvidence?: RideEvidence;
}
export interface TaskReceipts {
  epoch: string;
  versions: ReadonlyMap<number, number>;
  reports: ReadonlyMap<number, {kind:string; steps?:readonly Step[]}>;
}

export class MemoryReceiptConflict extends Error {
  constructor(message: string) {
    super(JSON.stringify({saved:false, written:false, reason:'stale_task_evidence', message}));
  }
}

type Point = [number,number,number];
const sameCell = (p:Point | null, q:Point | null) => p && q && p.every((v,i)=>v===q[i]);
const nearby = (p:Point | null, q:Point | null) => p && q && Math.hypot(...p.map((v,i)=>v-q[i]))<=6;
const negative = /受阻|卡住|失败|不通|无法|不能|不够|不足|缺少|没法|未能|没有|无安全|不了|(?:未|没)(?:下船|上岸|收回|回收|入包)|blocked|fail(?:ed|ure)|unreachable|cannot/i;
const resolved = /已(?:解决|解除|恢复|办妥|补齐|成功|上岸|收回|回收|入包|脱困|抵达|到达)|(?:后来|随后|最终|之后).{0,12}(?:成功|解决|收回|回收|上岸)|\b(?:resolved|recovered|now succeeded)\b/i;
const shore = /岸点|干岸|岸边|下船|上岸|离船|靠岸|disembark|land(?:ing)?\b|shore/i;
const recover = /(?:收回|收船|回收|入包|recover)/i;

type Row = {task:number; version:number; step:Step; effect:ObservedEffect; at:number};

/** Only an observed change on this exact operand can qualify a past failure.
 * A changed bag, "done", a new target in the same project or standing close
 * to a destination alone is insufficient. Never mark the original goal done. */
function newerReadback(failed:Row, later:Row, text:string): string | undefined {
  const a=failed.effect, b=later.effect;
  if (a.skill!==b.skill || later.step.outcome!=='ok') return;
  if (b.skill==='ride') {
    const old=failed.step.rideEvidence, next=later.step.rideEvidence;
    if (!old || !next || old.entityId!==next.entityId || next.operation==='drive'
      || !nearby(a.after.position,b.after.position)) return;
    const {before,after}=b;
    const gained=before.inventory && after.inventory && b.changed.inventory
      && Object.entries(after.inventory).some(([key,n])=>isPlainBoatEntityName(key) && n>(before.inventory![key]??0));
    const dry=next.dryAfter && shore.test(text);
    if (!dry && !(gained && recover.test(text))) return;
    return [dry?'已下船且有近处干地实测':'', gained?'船物品已入包':''].filter(Boolean).join('，');
  }
  if (b.skill==='goto' && sameCell(a.at,b.at) && b.changed.position && b.after.position
    && sameCell(b.at,b.after.position.map(Math.floor) as Point)) return '已实测到达该格';
  const item=failed.step.practiceInput?.item;
  if (!item || later.step.practiceInput?.item!==item) return;
  if (b.skill==='build' && sameCell(a.at,b.at) && b.changed.target && b.after.target?.name===item)
    return '原目标格已读到 '+item+'，朝向及整体验收另核';
  if (['take','craft'].includes(b.skill) && (b.skill!=='take' || sameCell(a.at,b.at))
    && b.changed.inventory && b.before.inventory && b.after.inventory) {
    const delta=(b.after.inventory[item]??0)-(b.before.inventory[item]??0);
    if (delta>0 && delta>=(failed.step.practiceInput?.count??1)) return '背包实测 '+item+' +'+delta;
  }
}

function receiptRows(r:TaskReceipts, dimension:string, now:number): Row[] {
  const rows:Row[]=[];
  for (const [task,version] of r.versions) {
    const report=r.reports.get(task);
    if (!report || !['done','blocked','partial'].includes(report.kind)) continue;
    for (const step of report.steps??[]) {
      const effect=step.observedEffect;
      if (!effect || effect.skill!==step.skill || !effect.dimension
        || normalizeDimension(effect.dimension)!==dimension) continue;
      const at=Date.parse(effect.after.at);
      if (Number.isFinite(at) && at<=now && now-at<=300_000) rows.push({task,version,step,effect,at});
    }
  }
  return rows.sort((a,b)=>b.version-a.version || b.step.step-a.step.step);
}

/** A coordinate alone is not a task reference. A failed climb to a cell and a
 * failed placement in it have different postconditions. */
function mentionsSkill(row:Row,text:string): boolean {
  if (row.effect.skill==='goto') return /抵达|到达|走到|赶路|落脚|寻路|到不了|过不去|无法到|goto|reach|route/i.test(text);
  if (row.effect.skill==='build') return /放置|建造|施工|搭建|补格|放不下|build|place/i.test(text);
  if (row.effect.skill==='take') return /取出|拿取|取物|拿不到|取不出|take/i.test(text);
  return false;
}

export function taskReceiptCorrection(r:TaskReceipts, dimension:string, now:number,
  note:{summary:string; content:string; recordedAt:string; source:{kind:string; reference?:string}}): string | undefined {
  if (!r.versions?.size || !r.reports || note.source.kind==='user_report') return;
  const recorded=Date.parse(note.recordedAt);
  if (!Number.isFinite(recorded) || now-recorded>300_000) return;
  const text=negative.test(note.summary)?note.summary:note.content;
  if (!negative.test(text) || resolved.test(note.summary) || (text!==note.summary && resolved.test(text))) return;
  const reference=note.source.reference?.trim();
  const named=reference?.match(/^(?:(?:task|任务)[:# ]+)?([\w-]+):(\d+)$/);
  if (named && named[1]!=='task' && named[1]!==r.epoch) return;
  const taskId=Number(named?.[2] ?? reference?.match(/^(?:task|任务)[:# ]+(\d+)$/)?.[1]
    ?? text.match(/#(\d+)\s*(?:受阻|失败|卡住|blocked|failed)/i)?.[1]);
  const cells=Array.from(text.matchAll(/[\[(（]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[\])）]/g),
    m=>m.slice(1).map(Number) as Point);
  if (!taskId && !cells.length) return;
  const rows=receiptRows(r,dimension,now);
  const checked=new Set<string>();
  for (const fail of rows) {
    if (!['fail','partial'].includes(fail.step.outcome) || fail.at>recorded) continue;
    if (taskId ? fail.task!==taskId : !mentionsSkill(fail,text) || !cells.some(cell=>sameCell(cell,fail.effect.at))) continue;
    if (fail.effect.skill==='ride' && !shore.test(text) && !recover.test(text)) continue;
    const key=JSON.stringify([fail.effect.skill,fail.effect.at,fail.step.practiceInput?.item,fail.step.rideEvidence?.entityId]);
    if (checked.has(key)) continue; // A genuinely new failure need not be dismissed because an older retry succeeded.
    checked.add(key);
    for (const later of rows) {
      if (later.version<fail.version || later.version===fail.version && later.step.step<=fail.step.step) break;
      if (later.at<fail.at) continue;
      const fact=newerReadback(fail,later,text);
      if (fact) return '任务#'+fail.task+' 的受阻是历史，后续 #'+later.task+' 第'+later.step.step+'步 '+later.effect.skill+' '+fact+
        '。未证明原目标完整达成。请保留先后结果，勿把旧失败写成现况。';
    }
  }
}

export type StorageSiteReader = (cell: Point) => { block: string; storage: boolean } | undefined;

interface SiteNote {
  kind: string;
  summary: string;
  content: string;
  source: { kind: string; observedAt?: string };
  archived: boolean;
  supersededBy?: string | null;
  validFrom?: string | null;
  validUntil?: string | null;
}

// Deliberately narrow: a labelled integer cell or an explicit predicate at
// that cell. A route past a chest, a planned move or a negative correction
// is not a claim about the block occupying the address now.
const storageLabel = /(?:^|[：:，,、])\s*(?:箱子|储物箱|木箱|木桶|(?:storage )?chest|barrel)(?:\s*(?:位于|在|at))?\s*$/iu;
const storageAt = /^\s*(?:是|有|为|is (?:a )?)(?:箱子|储物箱|木箱|木桶|chest|barrel)(?:可开|可用)?\s*(?:$|[，,、])/iu;
const conditional = /曾|此前|先前|以前|之前|原来|历史|过去|旧址|搬走|拆除|改成|变成|计划|准备|打算|想把|待核|待查|误记|误以为|可能|如果|假如|若是|听说|[?？]|\b(?:if|was|were|planned|formerly|possibly|maybe|previously|not)\b/iu;
const address = /[\[(（]\s*(-?\d{1,8})\s*[,，]\s*(-?\d{1,8})\s*[,，]\s*(-?\d{1,8})\s*[\])）]/gu;

function* storageCells(note: SiteNote): Generator<Point> {
  for (const body of [note.summary, note.content]) {
    for (const line of body.split(/[。；;\n!！]/u)) {
      if (conditional.test(line)) continue;
      for (const match of line.matchAll(address)) {
        const after = line.slice(match.index + match[0].length);
        const before = line.slice(0, match.index);
        if (storageAt.test(after) || (storageLabel.test(before) && /^\s*(?:$|[，,、])/u.test(after))) {
          yield [Number(match[1]), Number(match[2]), Number(match[3])];
        }
      }
    }
  }
}

/** Compare an agent's exact storage claim with a presently visible cell.
 * No inference about its contents, the past, or absent/unloaded cells. */
export function storageNoteCorrection(note: SiteNote, read: StorageSiteReader, now: number, writing: boolean) {
  if ((note.kind !== 'place' && note.kind !== 'resource') || note.source.kind !== 'agent_note'
      || note.archived || note.supersededBy || note.validFrom || note.validUntil) return;
  if (writing && note.source.observedAt && now - Date.parse(note.source.observedAt) > 300_000) return;
  const seen = new Set<string>();
  for (const cell of storageCells(note)) {
    const key = cell.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    const site = read(cell);
    if (site?.storage === false) return '(' + key + ') 现在可见为 ' + site.block +
      '，不能按箱子取物。只核实了此刻的方块，未判断过去。' +
      (writing ? '请改正地点或注明历史时间后再记。' : '需要取物时查当前可见容器。');
    if (seen.size >= 8) return; // Bound even a host-provided reader.
  }
}
