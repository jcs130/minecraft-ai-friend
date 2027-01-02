import type { GoalContinuity } from '../src/contracts/host.ts';
import type { MinecraftGoal } from './goal-board.ts';
import { evidenceExcerpt } from '../src/contracts/evidence-text.ts';
import { matchingVisit, pathContract, separateWalkCheck, walkCheckHint, type PathVisit } from './goal-path.ts';
import { acquisitionRequest, readAcquisition } from './goal-acquisition.ts';
import { stockLabels } from './goal-delivery.ts';
import { goalInventory, type GoalProbeContext, goalPlanSummary, judgmentNeedsReview, milestoneLabel, planEvidenceIssue, goalRegionIssue } from './goal-plan.ts';
import { passageHint } from './goal-passage.ts';
import { trustedGameChatSender } from './game-chat-lane.ts';
import type { WorldSnapshot } from './terrain.ts';

/** One short-lived review pointer per body. A rejected edit must not
 * reassign work, turn a draft into a verified goal, or move its evidence. */
export class GoalRevisionReview {
  private readonly fromRev: number;
  private readonly ownerRev: number;
  constructor(private readonly from: MinecraftGoal, private readonly owner: MinecraftGoal,
              private readonly world: string, private readonly at: number) {
    this.fromRev = from.revision ?? 1;
    this.ownerRev = owner.revision ?? 1;
  }
  involves(slot: number) { return slot === this.from.slot || slot === this.owner.slot; }
  read(goals: readonly MinecraftGoal[], world: string | null, now: number) {
    if (!world || world !== this.world || now < this.at || now - this.at >= 600_000 ||
        this.from === this.owner || !goals.includes(this.from) || !goals.includes(this.owner) ||
        this.fromRev !== (this.from.revision ?? 1) || this.ownerRev !== (this.owner.revision ?? 1)) return;
    return '#' + this.from.slot + ' 上次改写未生效，所提事项核对原槽 #' + this.owner.slot +
      ' v' + this.ownerRev + '，勿搬进度。';
  }
}

type Encounter = { name: string; uuid: string; at: number };

/** A pack can re-read a previously bound prerequisite, never reissue the action.
 * One outstanding read, one attempt per source observation, no retry on timeout.
 * The result itself is not trusted. Only normal admission against fresh facts
 * can put the slot back into the active view. */
export class GoalProofReader {
  private readonly attempts = new Set<string>();
  private pending?: object;
  private nextAt = -Infinity;

  tryRead(now: number, plan: {key: string; read: () => Promise<unknown>}, report: (failed: boolean) => void) {
    if (!Number.isFinite(now) || now < this.nextAt || this.pending || !plan.key ||
        plan.key.length > 256 || this.attempts.has(plan.key)) return;
    if (this.attempts.size >= 64) this.attempts.delete(this.attempts.values().next().value!);
    this.attempts.add(plan.key);
    this.nextAt = now + 60_000;
    const token = this.pending = {};
    const finish = (failed: boolean) => {
      if (this.pending !== token) return;
      this.pending = undefined;
      report(failed);
    };
    try { void plan.read().then(() => finish(false), () => finish(true)); }
    catch { finish(true); }
  }
}
/** One cursor per live body. Choosing an already-active project must not
 * falsify its status, progress times, proof history or recovery counters. */
export type GoalChoice={scope:string;slot:number;created:number;revision:number;at:number};

export function currentChoice(selection:GoalChoice|undefined, goal:MinecraftGoal, scope:string, now:number) {
  return selection && scope && selection.scope===scope && selection.slot===goal.slot &&
    selection.created===goal.at && selection.revision===(goal.revision??1) &&
    now>=selection.at && now-selection.at<15*60_000 && (goal.status??'active')==='active'
    ? selection : undefined;
}

export function chooseGoal(selection:GoalChoice|undefined, goal:MinecraftGoal, scope:string, now:number) {
  if (!scope || !Number.isFinite(now) || (goal.status??'active')!=='active' || goal.recheckHold) return selection;
  const next=goalPlanSummary(goal.plan).next;
  if (!next || next.blocker) return selection;
  return currentChoice(selection,goal,scope,now) ??
    {scope,slot:goal.slot,created:goal.at,revision:goal.revision??1,at:now};
}

type Scene = {
  scope?:string;
  choice?:GoalChoice;
  recentWalk?:(probe:PathVisit['path'])=>string|undefined;
  pathSupply?:(probe:PathVisit['path'], visit?:PathVisit, selected?:boolean)=>string|undefined;
  visit?: PathVisit;
  recent: readonly Encounter[];
  players: Record<string, { uuid?: string } | undefined>;
  entities: WorldSnapshot['entities'];
};

/** One projection for the limited handoff, idle decision and snapshot. It never edits
 * the board, claims consent, dispatches movement or looks up hidden coordinates. */
export function goalAttention(goals: MinecraftGoal[], now: number, scene?: Scene) {
  const active = goals.flatMap(goal => {
    if (goal.status === 'paused' || goal.status === 'blocked') return [];
    const next = goalPlanSummary(goal.plan).next;
    if (!next || next.blocker) return [];
    const settled = goal.plan.steps.reduce((at, step) =>
      step.state !== 'pending' && step.completedAt && step.completedAt <= now
        ? Math.max(at, step.completedAt) : at, 0);
    const activity = Math.max(goal.at || 0, goal.lastProgressAt || 0, settled);
    // A freshly added side note shouldn't displace a task with recent
    // progress. Explicit resume is also a choice. Neither is a permanent lock.
    const visit=matchingVisit(goal,scene?.visit,now);
    const preferred=currentChoice(scene?.choice,goal,scene?.scope??'',now);
    const engaged = Math.max(settled, goal.resumedAt ?? 0, visit?.at ?? 0,preferred?.at??0);
    return [{ goal, activity, engaged: engaged > 0 && engaged <= now && now - engaged < 15 * 60_000 ? engaged : 0 }];
  }).sort((a, b) => b.engaged - a.engaged || b.activity - a.activity || a.goal.slot - b.goal.slot);
  let first = active[0]?.goal;
  let cue: string | undefined;
  if (scene?.recent.length) {
    for (const {goal, activity} of active) {
      if (!/^(?:social|社交|同行)$/iu.test(goal.kind ?? '') || activity > now || now - activity > 600_000) continue;
      // Use an exact account in the current goal, never a nickname, roster entry or a quoted chat.
      const intention = [goal.target, goal.text, ...goal.plan.steps.map(s => s.do)].join(' ');
      const peer = scene.recent.find(p => p.at >= goal.at && p.at <= now && now - p.at < 90_000
        && /^[a-zA-Z0-9_]{3,16}$/u.test(p.name)
        && trustedGameChatSender(p.uuid, scene.players[p.name]?.uuid)
        && new RegExp('(?:^|[^A-Za-z0-9_])' + p.name + '(?![A-Za-z0-9_])', 'iu').test(intention));
      if (!peer) continue;
      first = goal;
      const visible = scene.entities.find(e => e.kind === 'player' && e.visible && e.name === peer.name
        && trustedGameChatSender(e.uuid, peer.uuid));
      const status = !visible ? '刚才在身边，当前未看见，勿假定已跟上'
        : visible.distance <= 6 ? '在身边，出发前确认对方意愿' : '现在已拉开距离，留意是否跟得上';
      cue = '同行目标 #' + goal.slot + '：' + peer.name + status + '。';
      break;
    }
  }
  const live = active.map(a => a.goal);
  const ordered = first ? [first, ...live.filter(g => g !== first), ...goals.filter(g => !live.includes(g))] : goals;
  const visit=first && matchingVisit(first,scene?.visit,now);
  const chosen=first && currentChoice(scene?.choice,first,scene?.scope??'',now);
  const paths=first && first.plan.steps.flatMap(step=>step.state==='pending'&&!step.blocker
    ? step.verify?.filter(p=>p.source==='path')??[] : []);
  const path=visit?.path ?? (paths?.length===1 ? paths[0] : undefined);
  const receipt=path?.walk && scene?.recentWalk?.(path);
  const inspection=path?.walk && first && separateWalkCheck(first.text,first.plan);
  const budget=path && !receipt && !inspection && scene?.pathSupply?.(path,visit,!!chosen);
  const route=receipt ? receipt : inspection ? pathContract(inspection)+'；'+walkCheckHint(inspection)
    : path && (visit || chosen || budget) && (pathContract(path) + (budget?'；'+budget:'') +
    (visit?.crossed ? '，两端已到过，通行不等于铺通。' : '。'));
  return { first, ordered, cue, ...(route ? {route} : {}) };
}

function clip(value: string, size: number) {
  const s = value.replace(/\s+/gu, ' ').trim();
  return evidenceExcerpt(s,size);
}

/** Reuse the checkpoint's exact, settled inventory proof to recommend
 * verification before another pickup. It says nothing about the source of
 * the stacks, delivery to another person, or completion of the project. */
export function currentStockReview(goal:MinecraftGoal|undefined, ctx:GoalProbeContext|undefined,
  worldKey:string|null, now:number) {
  if (!goal || !ctx || !ctx.realm || !worldKey || ctx.dimension!==worldKey ||
      goal.status==='paused' || goal.status==='blocked' || goal.recheckHold || goal.materialHold
      || goalRegionIssue(goal.plan,worldKey)) return;
  const step=goalPlanSummary(goal.plan).next;
  if (!step || step.state!=='pending' || step.blocker) return;
  const request=acquisitionRequest(step);
  if (request?.via!=='minimum') return;
  const since=Math.max(goal.at,goal.revisionStartedAt??0,goal.recoveredAt??0,goal.resumedAt??0,now-3000);
  const observed=readAcquisition(step,request,'',ctx,since,now,stockLabels,goal.target);
  if (observed?.via!=='item' || (goalInventory(ctx).get(observed.item)??0)<request.required) return;
  const stepNumber=goal.plan.steps.indexOf(step)+1;
  if (stepNumber < 1 || judgmentNeedsReview(step,stepNumber-1) || planEvidenceIssue(goal.plan,goal.text)) return;
  const checkpoint={slot:goal.slot, revision:goal.revision??1, step:stepNumber, count:observed.count, required:request.required};
  const text='背包实测/需求：'+observed.item+' '+observed.count+'/'+request.required+'（数量已够，来源未核）'
    +' · 第'+stepNumber+'步验收：未验收 · 当前下一步：先核对 mc_goal milestone #'+goal.slot+'，勿重采';
  return {text,checkpoint};
}

/** Recognise a copied introduction, not a shared topic. Do not merge
 * records or change verification rules. Naming a separate target opts out. */
export function copiedPendingPrefix(
  proposal: Partial<MinecraftGoal>, existing: readonly MinecraftGoal[], world:string|null,
): MinecraftGoal | undefined {
  const steps=proposal.plan?.steps;
  const bound=(g:Partial<MinecraftGoal>)=>g.evidenceScope || g.kind || g.projectId || g.blueprint ||
    g.siteId || g.structureId || g.delivery || g.signAnchor || g.progress;
  if(!world || !steps || steps.length<3 || !proposal.text || proposal.target || bound(proposal)
      || steps.some(s=>s.dependsOn?.length || s.do.trim().length<6 ||
         s.verify?.some(p=>p.source!=='inventory'))) return;
  const actions=steps.map(s=>s.do.trim());
  if(new Set(actions).size<3) return;
  // Require the same project wording as well as the complete ordered prefix.
  const parts=Array.from(proposal.text.matchAll(/(?=([\p{Script=Han}]{4}|\b[a-zA-Z][a-zA-Z0-9_-]{5,}\b))/gu),m=>m[1]!);
  const matches=existing.filter(g=>{
    if(bound(g) || (g.target && g.target!==world) || g.recheckHold || (g.status??'active')!=='active' ||
       !g.plan?.steps || g.plan.steps.length<=steps.length || goalRegionIssue(g.plan,world) ||
       !parts.some(word=>g.text.includes(word)))return false;
    return actions.every((action,i)=>{
      const s=g.plan.steps[i]!;
      return s.state==='pending' && !s.blocker && !s.verify?.length && !s.dependsOn?.length && s.do.trim()===action;
    });
  });
  return matches.length===1 ? matches[0] : undefined;
}

/** Reuse the scheduler's ordering, exclusion policy and inventory projection.
 * This projection does not run probes or reselect the foreground task. */
export function goalContinuity(
  goals: readonly MinecraftGoal[], first: MinecraftGoal | undefined, worldKey: string | null,
  display: (goal: MinecraftGoal)=>MinecraftGoal = g=>g, stockReview?: string, revisionNote?: string,
): GoalContinuity | undefined {
  if (!worldKey || !goals.length) return;
  const ref = (g: MinecraftGoal) => '#' + g.slot + ' v' + (g.revision ?? 1);
  const held = (g: MinecraftGoal) => g.status === 'blocked' || g.status === 'paused' || g.recheckHold;
  const foreign = (g: MinecraftGoal) => Boolean(goalRegionIssue(g.plan,worldKey));
  const current = first && goals.includes(first) && !held(first) ? first : undefined;
  const index = goals.map(g => ref(g) + (foreign(g) ? '异界待核' : g.status === 'paused' ? '停'
    : held(g) ? '阻' : g === current ? '当前' : goalPlanSummary(g.plan).next ? '候' : '待验')).join(' ');
  // Slot order is storage order. On a full board keep the newest local
  // obstacles ahead of explicit pauses. Never change scheduling or timestamps.
  const since = (g: MinecraftGoal) => g.blockedSince ?? g.revisionStartedAt ?? g.at ?? 0;
  const heldByPriority = goals.filter(held).sort((a,b) =>
    Number(foreign(a)) - Number(foreign(b)) ||
    Number(a.status==='paused') - Number(b.status==='paused') ||
    since(b) - since(a) || a.slot - b.slot
  );
  const holds = heldByPriority.slice(0,2).map(g => {
    if (foreign(g)) return ref(g)+' 地点待核，不沿用异界坐标';
    const view=display(g);
    const reason=(view.blockerReason || g.plan.steps.find(s => s.blocker)?.blocker?.reason || '核对原目标').trim();
    // Often the condition for resuming comes after a long diagnostics log.
    // Keep an entire trailing clause, never the suffix of a coordinate.
    const last=reason.match(/[^。！？；\n]+[。！？；]?$/u)?.[0]?.trim();
    const why=reason.length>78 && last && last.length<=52 && last!==reason
      ? clip(reason, 76-last.length)+' '+last : clip(reason,78);
    const label=ref(g)+(g.status==='paused' ? '暂停 ' : '受阻 ')+clip(view.text,32);
    return current ? label+'（非当前目标）恢复条件「'+why+'」' : label+' · '+why;
  });
  const check = goals.find(g=>!held(g)&&!foreign(g)&&!goalPlanSummary(g.plan).next);
  let focus = check ? ref(check)+' '+clip(display(check).text,45)+' 里程碑已记录，仍待验收'
    : '暂无可执行步骤，保留原计划。核实阻碍变化后再恢复。'
      + (goals.some(g => g.status === 'blocked' && !g.recheckHold && !foreign(g))
        ? '目标槽只管登记。获准自主且无停等约定，可先独立补一项前提，无须新开或恢复目标。' : '');
  if (current) {
    const plan=goalPlanSummary(current.plan);
    const next=plan.next;
    const identity=ref(current);
    if (foreign(current)) focus=identity+' 地点待核，不沿用异界坐标';
    else {
      const issue=planEvidenceIssue(current.plan,current.text);
      const label=identity+' '+clip(display(current).text,50)+' 里程碑'+milestoneLabel(current.plan,plan);
      const step=next ? current.plan.steps.indexOf(next) : -1;
      const place=current.signAnchor;
      const site=place?.dimension===worldKey ? ' 标记['+[place.x,place.y,place.z].join(',')+']'
        : current.blueprint ? ' 蓝图 '+clip(current.blueprint,32) : '';
      const advance=issue ? '核验条件待修订 '+clip(issue,56)
        : !next ? '待验收' : next.blocker ? '先核实阻碍 '+clip(next.blocker.reason,52)
        : judgmentNeedsReview(next,step) ? '第'+(step+1)+'步原判断待复核'
        : stockReview || '第'+(step+1)+'步待做 '+clip(next.do,60);
      focus='当前目标 '+label+site+' · '+advance;
    }
  }
  // A second incident on one project can occupy both detailed slots. Retain
  // short, attributed leads for the others only when nothing has the floor.
  // Do not merge on title, promote old plans to evidence, or split quantities.
  if (!current && !check) {
    const rest=heldByPriority.slice(2).filter(g=>g.status==='blocked' && !g.recheckHold && !foreign(g));
    const plain=(s?:string|null)=>s && /^[\p{L}][\p{L}\p{N}· ×_-]{0,23}$/u.test(s) ? s : '';
    const labels=rest.flatMap(g=>{
      const view=display(g), next=goalPlanSummary(view.plan).next;
      if (!next) return [];
      const target=plain(view.target), step=plain(next.do);
      return target || step ? [{slot:'#'+g.slot,target,step}] : [];
    });
    if (labels.length) {
      const prefix=' 另有受阻旧计划，分别核验：';
      const perSlot=Math.floor((175-focus.length-prefix.length)/labels.length)-1;
      const leads=labels.map(({slot,target,step})=>{
        const name=target ? slot+' '+target : slot;
        const full=step && step!==target ? name+'「'+step+'」' : name;
        return full.length<=perSlot ? full : name.length<=perSlot ? name : slot;
      });
      if (leads.some(s=>s.includes(' ')||s.includes('「'))) focus+=prefix+leads.join('、');
    }
  }
  if (revisionNote) focus=revisionNote+' · '+focus;
  return {worldKey, focus, index, holds};
}

/** Put the actionable step, versioned index and any hold before the host's
 * text limit. Full evidence and coordinates stay in the scoped goal query. */
export function goalContinuityLine(attention: ReturnType<typeof goalAttention> & { regionReviewSlots?: readonly number[] },
  display: (goal:MinecraftGoal)=>MinecraftGoal = g=>g, stockReview?: string): string {
  const { first, ordered } = attention;
  const ref = (g: MinecraftGoal) => '#' + g.slot + ' v' + (g.revision ?? 1);
  const index = ordered.map(g => ref(g) + (g.status === 'blocked' ? '阻' : g.status === 'paused'
    ? '停' : !goalPlanSummary(g.plan).next ? '待验' : g === first ? '当前' : '候')).join(' ');
  const plan = first && goalPlanSummary(first.plan);
  const invalid = first && planEvidenceIssue(first.plan,first.text);
  const head = first && invalid
    ? '目标:' + ref(first) + ' 验收待复核，先 revise。' + clip(invalid, 82)
    : first && plan?.next
    ? '目标:' + ref(first) + ' ' + clip(display(first).text, 52) + ' 里程碑:' + milestoneLabel(first.plan,plan)
      + (judgmentNeedsReview(plan.next,first.plan.steps.indexOf(plan.next)) ? ' 原判断未达标，先用 mc_goal '+JSON.stringify({
        reopen:{slot:first.slot,step:first.plan.steps.indexOf(plan.next)+1,reason:'原判断回执与验收条件不符'},
      }) : '') + (stockReview ? ' '+stockReview : ' 下一步:'+clip(plan.next.do, 64)) + passageHint(plan.next)
    : '目标:暂无可执行步骤，核验待验项目或重新评估阻碍';
  const hold = ordered.find(g => g.status === 'blocked' && g.recheckHold)
    ?? ordered.find(g => g.status === 'blocked')
    ?? (!first ? ordered.find(g => g.status === 'paused') : undefined);
  const otherRechecks = !first
    ? ordered.filter(g => g !== hold && g.status === 'blocked' && g.recheckHold)
    : [];
  const otherRecheckTag = otherRechecks.length
    ? '；另 ' + otherRechecks.map(g => ref(g)).join('/') + ' 亦待核实 resume'
    : '';
  // A region review is a projection. The stored slot is still active, so a
  // resume would be rejected and cannot make its coordinates verifiable.
  const why = hold && attention.regionReviewSlots?.includes(hold.slot)
    ? ' · ' + ref(hold) + ' 区域待核对，确认后 revise' + otherRecheckTag
    : hold ? ' · ' + ref(hold) + (hold.recheckHold ? '已改计划，旧阻塞待核实:' : hold.status === 'paused' ? '暂停:' : '阻塞:')
    + clip(display(hold).blockerReason ?? '查原目标', 24) + '，条件变化核实后 resume' + otherRecheckTag : '';
  const rest = ordered.filter(g => g !== first).map(g => ref(g) + ' ' + clip(display(g).text, 33));
  return [clip(head + ' · ' + index + why, 265),
    ...(attention.route ? [attention.route] : []), ...rest].join(' · ');
}

const NOCTURNAL_MOB_GOAL_RE = /(?:骷髅(?!马)|skeleton(?!_horse)|僵尸(?!村民|猪灵)|zombie(?!_villager|_piglin)|苦力怕|爬行者|creeper|幻翼|phantom|夜怪|刷夜怪|(?:刷|打|猎|狩猎|收集|获取|攒|交付).{0,14}(?:骨头|bones?|腐肉|火药|gunpowder))/iu;
const WITHER_ONLY_RE = /(?:凋灵骷髅|凋零骷髅|wither_skeleton)/iu;

function hasDaylightCycle(snap: Pick<WorldSnapshot, 'dimension' | 'world'>): boolean {
  const dimType = String(snap.world?.dimensionType ?? '').toLowerCase();
  if (dimType) {
    if (dimType.includes('nether') || dimType.includes('end')) return false;
    if (dimType.includes('overworld')) return true;
  }
  const dim = String(snap.dimension ?? '').toLowerCase();
  if (dim.includes('nether') || dim.includes('the_end') || dim === 'end') return false;
  return true;
}

function goalSeeksNocturnalMobs(goal: MinecraftGoal): boolean {
  const pendingSteps = goal.plan.steps.filter(s => s.state === 'pending');
  if (pendingSteps.length === 0) return false;
  const text = [goal.text, goal.target ?? '', ...pendingSteps.map(s => s.do)].join(' ');
  if (!NOCTURNAL_MOB_GOAL_RE.test(text)) return false;
  if (WITHER_ONLY_RE.test(text)) {
    const stripped = text.replace(new RegExp(WITHER_ONLY_RE.source, 'giu'), '');
    if (!NOCTURNAL_MOB_GOAL_RE.test(stripped)) return false;
  }
  return true;
}

/** Concise survival cue when hunting nocturnal/undead mobs outdoors in sunlit daytime. */
export function daytimeNocturnalGoalCue(
  goals: readonly MinecraftGoal[],
  snap: Pick<WorldSnapshot, 'dimension' | 'world' | 'timeOfDay' | 'light' | 'position'>,
): string | null {
  if (!goals.length || !hasDaylightCycle(snap)) return null;
  if (!Number.isFinite(snap.timeOfDay) || snap.timeOfDay < 0 || snap.timeOfDay >= 12000) return null;
  const sunlitOutdoors = snap.light !== null ? snap.light >= 12 : snap.position.y >= 55;
  if (!sunlitOutdoors) return null;
  const active = goals.filter(g => g.status !== 'blocked' && g.status !== 'paused');
  const pool = active.length > 0 ? active : goals;
  const nocturnalGoals = pool.filter(goalSeeksNocturnalMobs);
  if (!nocturnalGoals.length) return null;
  const hasDaytimeAlternative = goals.some(g => !goalSeeksNocturnalMobs(g));
  return hasDaytimeAlternative
    ? '[昼夜参考] 当前白天露天不刷骷髅/僵尸且亡灵怪见光燃烧；刷怪宜入地下矿洞/刷怪笼，或趁白天先推进其他建筑/采集目标，入夜再回地表。'
    : '[昼夜参考] 当前白天露天不刷骷髅/僵尸且亡灵怪见光燃烧；白天刷怪宜下地下矿洞/找刷怪笼，或先采集/建造，入夜再回地表猎怪。';
}

/** Read the stored board only after stronger checks (stock, project, team)
 * had no result. An unrelated revision cannot make the other blocked rows
 * disappear. Never expose the revision itself or authorize a retry. */
export function independentBlockedPeers(board:readonly MinecraftGoal[], now:number,
    local?: { world: string; excluded?: ReadonlySet<number> }) {
  if (board.length<2 || !board.every(g=>g.status==='blocked' && !g.blueprint && !g.projectId &&
      !g.siteId && !g.structureId && !g.delivery && g.blockedSince && g.blockedSince<=now)) return;
  const pending=board.filter(g=>g.recheckHold);
  if (!pending.length || pending.some(g=>g.recheckHold!==true || g.blockerKind!=='other' ||
      !Number.isSafeInteger(g.revision) || (g.revision??1)<2)) return;
  // Mixed boards include an explicit pause. Do not arbitrate overlapping holds
  // there. On a fully blocked board the world has already checked higher
  // priority work: only an ordinary, local, unbound peer may supply a hint.
  if (!local && (pending.length!==1 || pending[0].evidenceScope)) return;
  const peers=board.filter(g=>!g.recheckHold && (!local || (!g.evidenceScope &&
    !local.excluded?.has(g.slot) && !goalRegionIssue(g.plan,local.world))));
  if (peers.length) return peers.map(g=>g.slot).sort((a,b)=>a-b);
}

/** Classify stored rows, never turn a reservation into a runnable goal.
 * A pause applies to that row. A revision still awaiting verification is
 * neither a pause nor a candidate. Use the same checks as the all-blocked
 * board to admit only its unrelated, ordinary peers. */
export function mixedIdleSlots(board: readonly MinecraftGoal[], now: number) {
  const paused = board.filter(g => g.status === 'paused');
  if (!paused.length || paused.some(g => g.recheckHold)) return;
  const stopped = board.filter(g => g.status === 'blocked');
  if (!stopped.length || paused.length + stopped.length !== board.length) return;
  const blocked = stopped.some(g => g.recheckHold)
    ? independentBlockedPeers(stopped, now) : stopped.map(g => g.slot);
  if (blocked?.length) return { paused: paused.map(g => g.slot), blocked };
}
