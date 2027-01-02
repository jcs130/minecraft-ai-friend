import { evidenceExcerpt } from '../contracts/evidence-text.ts';
import type { EventEnvelope, ToolOutcome, WorldRequestFacts } from './contracts.ts';

const nonProgressSkills = new Set(['observe', 'probe', 'check', 'look', 'menu_close', 'chat', 'wait']);
const nonProgressBodyVerbs = new Set(['observe', 'inventory', 'look', 'chat', 'wait', 'stop']);

/** Small, current facts for idle cues. Simulator estimates never hold the body. */
export interface IdleWorkFacts {
  sampledAtMs: number;
  /** Native passenger, ownership and dry feet observed together. Not a request to dismount. */
  boatLanding?: { id: number; bank: [number, number, number] };
  /** Only slot numbers. A scheduling hold never authorizes work on those slots. */
  independentWhileDeferred?: readonly number[];
  /** Active in storage but not cleared for execution. Keep the board intact. */
  admissionReview?: NonNullable<WorldRequestFacts['readiness']>['admissionReview'];
  /** Inventory-derived options only. No pre-authorized clicks, transfers, or work. */
  preparation?: {free:number;note:string} & (
    | {kind:'merge';steps:readonly [{skill:'organize';sort:false;includeHotbar:true}]}
    | {kind:'equip';steps:readonly [{skill:'equip';item:string}]}
    | {kind:'storage';steps:readonly []}
    | {kind:'craft';iron:number;cost:number;station?:'carried'|'can-craft'|'unconfirmed';steps:readonly {skill:'craft'|'equip';item:string}[]}
  );
  /** Same fresh, optional signal as request readiness. Never authorizes consumption. */
  meal?: NonNullable<WorldRequestFacts['readiness']>['meal'];
  /** An agent-pinned historical intention, never a proof of progress. */
  intention?: { id: string; revision: number; summary: string };
  /** Freshly sampled native idle state. Not authorization to continue a one-shot task. */
  bodyReady?: true;
  goal?: {
    slot: number;
    revision: number;
    text: string;
    next: string;
    completed: number;
    total: number;
    isBuild?: boolean;
    ageMinutes?: number;
  };
  onlinePlayers?: readonly string[];
  /** Parked slots on this board only. Never a grant to act or evidence of a global stop. */
  parked?: {slots: readonly number[]; night?: true; item?: 'fishing_rod'|'filled_map'|'writable_book'};
  /** Sole revised, still blocked goal. No old evidence, eligibility or authorization. */
  recheck?: {slot: number; revision: number; stock?: {item:string; carried:number; required:number}};
  /** Last recorded blocker. Neither a new task nor evidence that the prerequisite has cleared. */
  obstacle?: {slot:number; revision:number; reason:string};
  /** On a fully blocked board, the unique site can differ from the latest obstacle. */
  projectHold?: {slot:number; revision:number};
  /** Board has both paused and blocked goals with zero active goals. Never a grant to resume. */
  inactiveMix?: {
    paused: readonly number[];
    blocked: readonly number[];
    obstacle?: { slot: number; revision: number; reason: string };
  };
  /** Fresh carried tools for optional work. afterTask is present only on a
   * confirmed empty board following a completed task. Never grants permission. */
  solo?: {night:boolean; item?: 'fishing_rod'|'filled_map'|'writable_book'; afterTask?:number};
  /** Sole active goal is temporarily held waiting on a co-op partner with zero solo active goals. */
  collaborationWait?: {
    slot: number;
    phase: 'invite' | 'waiting' | 'defer';
    paused?: readonly number[];
    blocked?: readonly number[];
  };
  /** Live projection for a single started project. Never a grant to resume. */
  project?: {slot:number; revision:number; summary:string; next:string; other:string;
    measurement?:{version:string;matched:number;total:number;conflicts:number}};
  blockedBuild?: {
    slot: number;
    revision: number;
    text: string;
    blueprintKey: string;
    anchor?: readonly [number, number, number];
    missingItem: string;
    missingCount: number;
    suggestedTo: string;
  };
  furnace?: { at: readonly [number, number, number]; loadedAtMs: number; estimatedDoneAtMs: number };
}

/** Only an admitted physical task restarts the pre-poll idle window. Immediate
 * receipts, chat, preview, and game queries lack start/ownership evidence. */
export function includesBodyWork(steps: readonly unknown[]): boolean {
  return steps.some(item => {
    const step = item as { skill?: string; dryRun?: boolean } | null;
    return !!step && typeof step.skill === 'string' && step.dryRun !== true && !nonProgressSkills.has(step.skill);
  });
}

export function acceptedIdleWork(name: string, args: Record<string, unknown>, result: ToolOutcome): boolean {
  const receipt = result.execution;
  if (result.failed || !receipt || receipt.terminal || !['accepted', 'running'].includes(receipt.phase)) return false;
  if (name === 'mc_script') return receipt.kind === 'method';
  if (name === 'mc_body') {
    return receipt.kind === 'task' && args.op === 'act'
      && typeof args.verb === 'string' && !nonProgressBodyVerbs.has(args.verb);
  }
  return receipt.kind === 'task' && name === 'mc_do' && Array.isArray(args.steps)
    && includesBodyWork(args.steps);
}

/** A terminal by itself isn't evidence of physical progress. A blocked parent
 * may nevertheless have validated effects from its earlier successful steps. */
export function idleTaskEffect(event: Pick<EventEnvelope, 'execution'>): boolean {
  const receipt = event.execution;
  const steps = receipt?.evidence?.steps;
  return receipt?.kind === 'task' && receipt.terminal && Array.isArray(steps)
    && steps.some(step => {
      const effect = step?.observedEffect;
      if (nonProgressSkills.has(step?.skill) || effect?.schema !== 'agent-mc-observed-effect/v1'
        || !['ok', 'partial'].includes(step?.outcome)) return false;
      return effect.changed?.target === true || effect.changed?.inventory === true || effect.changed?.position === true;
    });
}

/** Both the world status and the SDK's structured currentFacts() carry this sample. */
export function currentIdleWork(facts: WorldRequestFacts | Pick<WorldRequestFacts, 'idleWork'> | null, nowMs: number): IdleWorkFacts | undefined {
  const work = facts?.idleWork;
  if (!work || !Number.isFinite(work.sampledAtMs) || work.sampledAtMs > nowMs || nowMs - work.sampledAtMs > 10_000) return;
  return work;
}

/** Retry a different prerequisite instead of replaying a failed body task.
 * Only usable with the matching slot and revision in this same sample. */
export function constructionChoice(work: IdleWorkFacts, alternative = false): string | undefined {
  const p = work.project;
  if (work.projectHold && (work.recheck || work.blockedBuild || !work.obstacle)) return;
  const held = work.projectHold ?? work.recheck ?? work.obstacle ?? work.blockedBuild;
  if (!p || !held || work.parked || work.goal || work.bodyReady || work.intention || work.furnace || work.meal ||
      p.slot !== held.slot || p.revision !== held.revision || !Number.isSafeInteger(p.slot) || p.slot<1 ||
      !Number.isSafeInteger(p.revision) || p.revision<1) return;
  const b = work.obstacle;
  const other = !alternative && b && b.slot !== p.slot
    ? `#${b.slot} v${b.revision} 受阻，原记录 ${JSON.stringify(blockerNote(b.reason))}。可换途径补前提，勿反复去已到的同一点。另有` : '';
  return other + p.summary + '。受阻仅暂停原单。若已获自主授权、现场安全且无停手或等候约定，本轮' +
    (alternative ? '换办法：'+p.other : '先解决前提：'+p.next) +
    '条件实证改变后再恢复工程；暂不可行就另做一件能验收的事。';
}

function blockerNote(reason:string) {
  return evidenceExcerpt(reason.replace(/[\s\u0000-\u001f\u007f]+/gu,' ').trim(),90);
}

/** Advisory only. The recorded reason can guide the next check, never establish
 * a live shortage, permission to use a chest, or a destination to walk to.
 * Keep the retry safe to display without copying arbitrary goal text. */
export function prerequisiteAdvice(reason: string): string {
  const hint = blockerNote(reason);
  if (/缺料|缺材料|缺木头|缺木板|缺原木|材料不够|木板不够|原木不够|木头不够|还缺|还差|用完|耗尽|材料不足|缺\s*\d+\s*(?:格|块|个|份)|\b(?:shortage|out of materials|missing materials|not enough materials)\b/iu.test(hint)) {
    return '若仍缺料，先核对随身库存和已知箱存，按需用 mc_bag 的 storage 明细查物品。确认有权取用再取，仍不足就找安全来源或核实可替代材料。';
  }
  if (/路堵|堵路|入口|挡路|绕不过|无法到达|够不到|不可达|no[-_ ]?path|unreachable/iu.test(hint)) {
    return '若通行仍受阻，围绕原目的地核对另一侧入口、落脚点或可先做的部分。不要重复冲撞同一格。';
  }
  return '选一个尚未试过的办法补齐前提，用实际回执核对是否可继续。';
}

/** Closed, read-only inventory comparison. No raw goal or blocker prose. */
export function stockRecheckNote(work: IdleWorkFacts): string | undefined {
  const check = work.recheck, stock = check?.stock;
  if (!check || !stock || !Number.isSafeInteger(check.slot) || check.slot < 1 || check.slot > 5
      || !Number.isSafeInteger(check.revision) || check.revision < 2
      || typeof stock.item !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(stock.item)
      || !Number.isSafeInteger(stock.carried) || stock.carried < 0
      || !Number.isSafeInteger(stock.required) || stock.required < 1) return;
  const diff = stock.required - stock.carried;
  return '#'+check.slot+' v'+check.revision+' 改计划后仍受阻，随身 '+stock.item+' '+stock.carried+'/'+stock.required+
    (diff > 0 ? '，还缺 '+diff+'。不要反复查包或重试原落点。先解决回程或补给的一步。'
      : '，数量已足，别重复采集。仍须核实原阻碍与取得来源。')+
    '仅在安全且获准行动时推进，确认条件改变再 resume；未自动恢复或结案。';
}

export function describeIdleWork(work: IdleWorkFacts | undefined): string[] {
  const lines: string[] = [];
  // Reuse the already scheduled cue. Only a positive reading from this
  // sample proves free time. A hidden/paused board or a carry item does not.
  const after = work?.solo?.afterTask;
  if (work && after !== undefined && Number.isSafeInteger(after) && after > 0
      && Number.isFinite(work.sampledAtMs)
      && Object.keys(work).every(key => key === 'sampledAtMs' || key === 'solo')) {
    return ['任务 #'+after+' 已结束，当前目标板为空。单次委托或有停手、等待约定就收住。'
      + '获准持续自主时，按现场选一件能核对结果的小事，先做安全的一步。开箱查看、重复记笔记都不算新进展，勿重开旧单。'];
  }
  const meal = work?.meal;
  if (meal && Number.isInteger(meal.food) && meal.food >= 0 && meal.food <= 6
    && [meal.candidates, meal.paused].every(n => Number.isSafeInteger(n) && n >= 0)) {
    // A stale route is a bad wake-up instruction when survival is at risk. Keep its identity, not the old directions.
    const goal = work?.goal;
    const keep = goal ? `原目标 #${goal.slot} v${goal.revision}（${goal.completed}/${goal.total}）保留待核。` : '';
    const action = meal.pending ? '进食待确认，勿重发。'
      : meal.candidates > 0 ? '核对口粮后尝试补给，以实际饱食变化为准。'
      : meal.optionsChecked ? '补给办法已查过，勿循环查询或重吃未确认的同一份。按已知条件取用可用口粮、就近安全补给或向同伴求援；有危险先避险。'
      : '用 mc_options {"intent":"food"} 比较可行补给，已查过就先做安全的一步并核实结果。';
    return [`饥饿 ${meal.food}/20，常规口粮候选 ${meal.candidates} 件${meal.paused ? '，另有 ' + meal.paused + ' 件暂停尝试' : ''}。${action}${keep}仍须遵守授权、暂停和等待条件。`];
  }
  const landing = work?.boatLanding;
  if (landing && !meal?.pending && Number.isSafeInteger(landing.id) && landing.id >= 0
      && Array.isArray(landing.bank) && landing.bank.length === 3 && landing.bank.every(Number.isSafeInteger)) {
    return [`本人放置的船 #${landing.id} 旁有干岸候选 [${landing.bank.join(',')}]，与停船水格不同。若要上岸且允许行动，确认安全后可用 mc_do {"steps":[{"skill":"ride","off":true}]}，以落脚和入包回执为准。`];
  }
  const choice = work && constructionChoice(work);
  if (choice) return [choice];
  const deferred = work?.independentWhileDeferred;
  if (!work?.recheck && deferred?.length && deferred.length<=5 && deferred.every(n=>Number.isSafeInteger(n) && n>0 && n<=5)
      && !work?.goal && !work?.meal && !work?.furnace && !work?.collaborationWait) {
    lines.push('保留暂缓目标 '+deferred.map(n=>'#'+n).join('/')+'。没有新证据，不再原地复查、验收或另建同一目标。若已获自主游玩授权且无停手或等候约定，先选一件无关的小事直接做，如取一份确实缺少的补给或实走一条新路线，以实收或实到为准。');
  }
  const review = work?.admissionReview;
  if (review && !work.goal && !work.parked && !work.collaborationWait &&
      review.length > 0 && review.length <= 5 && review.every(r =>
      Number.isSafeInteger(r.slot) && r.slot > 0 && r.slot <= 5 &&
      Number.isSafeInteger(r.revision) && r.revision > 0)) {
    lines.push('目标 '+review.map(r=>'#'+r.slot+' v'+r.revision).join('/')+' 的前提待复核，保留原槽，勿重复领取、暂停或结案。'
      +'先看最新回执。若仍无凭据且允许自主行动，可先补给或核实另一条可走的路线，勿原地重复观察。');
  }
  if (work?.intention && !work.goal) {
    lines.push('上次自己留下的计划（历史记录，先核对现况与原单，再决定续做、调整或归档）：' + work.intention.summary);
  }
  if (work?.bodyReady && !work.goal && !work.blockedBuild && !work.obstacle) {
    lines.push('若已获持续自主游玩授权，优先兑现与同伴的约定。阶段收尾后结合现场、兴趣和身体能力，自选一件能验收的小事并开始做，遇阻换办法。用 mc_body 核对现场与结果。一次性委托、暂停和明确等待条件仍按原约定。');
  }
  if (work?.goal) {
    const { slot, revision, text, next, completed, total, isBuild, ageMinutes } = work.goal;
    let line = `当前未完目标 #${slot} v${revision}（${completed}/${total}）：${text}。下一步：${next}。`;
    const p=work.project;
    if(isBuild && p && p.slot===slot && p.revision===revision) {
      line=p.summary+'。数量以现场为准。'+p.next+' 原计划待核：'+next;
    } else if (isBuild && typeof ageMinutes === 'number' && ageMinutes >= 90) {
      const onlineHint = work.onlinePlayers?.length ? `（当前在线玩家：${work.onlinePlayers.slice(0, 4).join('、')}）` : '';
      line += `工程已持续约 ${ageMinutes} 分钟${onlineHint}。优先核实原先卡点、当前余料和替代入口。只有确实暂不可行才保留恢复条件，另用 mc_options {"intent":"inspire"} 找独立事项。`;
    }
    lines.push(line);
  } else if (work?.blockedBuild) {
    const b = work.blockedBuild;
    const where = b.anchor ? `（锚点 [${b.anchor.join(',')}]）` : '';
    lines.push(
      `目标 #${b.slot} v${b.revision} 受阻。蓝图「${b.blueprintKey}」${where}估缺 ${b.missingItem}×${b.missingCount}。`
      + `可先找料。若允许换料，核对用途、库存和验收要求后再考虑 replace_material（候选 ${b.suggestedTo}）。`
      + `确认阻碍解除后才用 mc_goal {"resume":${b.slot}}。获准自主且无停等约定，可先做独立事项。`,
    );
  } else if (work?.parked && !work.obstacle && !work.intention && !work.bodyReady && !work.furnace) {
    const {slots,item}=work.parked;
    if (slots.length && slots.length<=5 && slots.every(n=>Number.isSafeInteger(n)&&n>0&&n<100)) {
      const idea=item==='fishing_rod' ? '带着钓竿，可核对安全水边。'
        : item==='filled_map' ? '带着地图，可核对图上还没走过的地方。'
        : item==='writable_book' ? '带着书与笔，可记录一件亲历的发现。'
        : '缺灵感可查一次 mc_options {"intent":"inspire"}。';
      lines.push(slots.map(n=>'#'+n).join('/')+' 仅暂停这些项目。仅真人刚要求原地停手或死等人不动才守约；获准自主游玩且无此约定时，勿原地空转等待，本轮直接用 mc_do 另选一件单人能收尾的事开始做。'+idea);
    }
  } else if (work?.recheck && !work.parked && !work.obstacle && !work.furnace && !work.intention && !work.bodyReady) {
    const {slot, revision} = work.recheck;
    if (!work.recheck.stock && deferred?.length && deferred.length<=4 &&
        deferred.every(n=>Number.isSafeInteger(n)&&n>0&&n<=5&&n!==slot)) {
      lines.push('#'+slot+' v'+revision+' 改过计划，保留原阻碍，凭据有变化再核。若获准自主且无停等约定，先做一件安全、独立可验收的小事，补给或核实路线，按实收或实到为准。');
    } else lines.push(stockRecheckNote(work) ?? `#${slot} v${revision} 已改计划，仍受阻。若获准自主、无停等约定且安全，可到能看清的位置核验一处关键条件；仍不明就保留目标，先做一件独立可验收的小事。`);
  } else if (work?.obstacle) {
    const b=work.obstacle;
    const note=blockerNote(b.reason);
    lines.push(`#${b.slot} v${b.revision} 受阻，原记录 ${JSON.stringify(note)}。${prerequisiteAdvice(note)}确认变化后再续。仍受阻时不要原地空转等待，立即用 mc_do 做一件独立可验收的小事，保留原目标，仅真人明确要求停手时遵守暂停和等候约定。`);
  } else if (work?.inactiveMix && !work.intention && !work.bodyReady && !work.furnace) {
    const { paused, blocked, obstacle } = work.inactiveMix;
    if (paused.length && blocked.length && paused.length + blocked.length <= 5
      && [...paused, ...blocked].every(n => Number.isSafeInteger(n) && n > 0 && n < 100)) {
      const lead = `${paused.map(n => '#' + n).join('/')} 暂停、${blocked.map(n => '#' + n).join('/')} 受阻`;
      const ob = obstacle ? `（最近受阻 #${obstacle.slot} v${obstacle.revision}：${JSON.stringify(blockerNote(obstacle.reason))}）` : '';
      lines.push(`${lead}${ob}，当前无进行中目标。仅真人明确要求原地停手或死等人不动才守约；无此约定且获准自主游玩时，勿原地空转等待，保留原目标并立即用 mc_do 另选一件独立可验收的小事开始做（缺方向可查一次 mc_options {"intent":"inspire"}）。`);
    }
  } else if (work?.collaborationWait && !work.intention && !work.bodyReady && !work.furnace) {
    const { slot, phase } = work.collaborationWait;
    if (Number.isSafeInteger(slot) && slot > 0 && slot < 100) {
      const label = phase === 'waiting' ? '邀约待答' : '协作搭档未到场';
      lines.push(`协作目标 #${slot}（${label}）当前缺搭档在场，且表内无其他进行中单人目标。若未与真人明确约定原地死等，不要一直蹲在集合点空等：可先用 mc_goal 将 #${slot} 标为 block 或 pause 记录恢复条件，立即另选一件可独立推进并验收的单人事项开始做（缺方向可查一次 mc_options {"intent":"inspire"}）。`);
    }
  }
  if (work?.furnace) {
    const remaining = Math.max(0, Math.ceil((work.furnace.estimatedDoneAtMs - work.sampledAtMs) / 1000));
    lines.push(`炉子 (${work.furnace.at.join(', ')}) 有已记录的后台烧炼，预计剩 ${remaining} 秒，实际成品须核对输出槽；身体可以同时做别的事。`);
  }
  if (work?.preparation && !work.project && !work.blockedBuild && !work.parked && !work.furnace && !work.collaborationWait)
    lines.push(work.preparation.note);
  return lines;
}
