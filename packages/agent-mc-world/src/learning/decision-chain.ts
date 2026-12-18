import { LEVEL_GOTO_RANGE, horizontalBlockDistance } from '../../core/geometry.ts';
import type { GameplayRecord, Point } from './assessment.ts';
import type { PolicyGoalWitness } from './policy-statistics.ts';
import { selectPolicyProposal } from './rollout.ts';

/** Historical decision writers briefly published an empty operation before
 * recording a proposal under the same source ID. Never count it as a
 * submission, including when only this revision survived recording. */
export function isPendingDecisionPlaceholder(row: GameplayRecord): boolean {
  return row.kind==='operation' && row.tool==='host-decision' && row.dispatch==='pending' &&
    !!row.decisionId && row.requestId==='decision:'+row.decisionId && !row.decision &&
    !row.executionId && !row.phase && row.terminal!==true &&
    row.operations.length===0 && row.effects.length===0 && row.intents.length<=1 &&
    row.intents.every(value=>Object.entries(value).every(([k,v])=>k==='keys'&&Array.isArray(v)&&!v.length));
}

/** Local movement only. Horizontal arrivals follow GoalNearXZ and never
 * certify an altitude, another step, or the larger plan. */
export function approachWitness(row: GameplayRecord): PolicyGoalWitness | null {
  const before = row.before, after = row.after, target = row.intents[0]?.at;
  const xz = row.intents[0]?.horizontalAt;
  if (row.kind !== 'operation' || row.operations.length !== 1 || row.operations[0] !== 'goto' ||
      row.intents.length !== 1 || row.intents[0]?.skill !== 'goto' || row.policy?.mode === 'shadow'
      || (!!xz === !!target) || (xz && (xz.length!==2 || !xz.every(Number.isFinite)))
      || (target && (target.length!==3 || !target.every(Number.isFinite)))
      || row.dispatch !== 'returned' || !row.terminal || !row.executionId || !row.decisionId
      || !['completed','blocked','failed'].includes(row.phase ?? '') ||
      !before?.dimension || before.dimension !== after?.dimension || !before.position || !after.position) return null;
  const start = Date.parse(row.at), finish = Date.parse(row.updatedAt);
  const a = Date.parse(before.at), b = Date.parse(after.at);
  if (![start,finish,a,b,...before.position,...after.position].every(Number.isFinite) ||
      Math.abs(a-start)>2000 || Math.abs(b-finish)>2000 || b<=a || b<=start || finish<start) return null;
  const dist = (p: Point) => xz ? horizontalBlockDistance(p, xz)
    : Math.hypot(p[0]-target![0]-.5,p[1]-target![1],p[2]-target![2]-.5);
  const threshold = xz ? LEVEL_GOTO_RANGE : 1.5;
  const from = dist(before.position), to = dist(after.position);
  // Never count a no-op, an unexecuted admission failure or a wider legitimate
  // stopping radius as a witnessed failure. Partial/cancelled work is censored.
  if (from <= threshold || Math.hypot(...after.position.map((v,i) => v-before.position![i])) < .05
      || !row.effects.some(e => e.step === 1 && e.skill === 'goto' && e.position === true)) return null;
  const success = to <= threshold;
  if (success !== (row.phase === 'completed')) return null;
  return {scopeKey:row.scopeKey,sourceId:row.sourceId,executionId:row.executionId,success,
    evaluatorId:xz ? `goto-xz-within-${threshold}` : 'goto-cell-within-1.5',evaluatorRevision:'1',evidenceRefs:[row.sourceHash, before.at, after.at]};
}

/** This is a report only. It has no control port and never changes the live assignment. */
export function decisionChains(records: Iterable<GameplayRecord>, witnesses: Map<string,PolicyGoalWitness|null>) {
  const policies = new Map<string, { policyId:string; revision:string; layer:string; mode:string;
    decisions:number; selected:number; submitted:number; executed:number; measured:number; successes:number;
    byEvaluator:Map<string,{evaluatorId:string;evaluatorRevision:string;measured:number;successes:number}> }>();
  const seen = new Set<string>(), episodes = new Set<string>();
  let preview = 0;
  for (const row of records) {
    const p = row.policy;
    if (!p || !row.decisionId || isPendingDecisionPlaceholder(row)) continue;
    const key = JSON.stringify([p.policyId,p.revision,p.layer,p.mode]);
    const counter = policies.get(key) ?? {policyId:p.policyId,revision:p.revision,layer:p.layer,mode:p.mode,
      decisions:0,selected:0,submitted:0,executed:0,measured:0,successes:0,byEvaluator:new Map()};
    policies.set(key,counter);
    const id = JSON.stringify([key,row.scopeKey,row.run,row.sessionId,row.decisionId]);
    if (!seen.has(id)) { seen.add(id); counter.decisions++; }
    if (row.kind === 'policy-shadow' && p.mode === 'shadow') {
      counter.selected++;
      const episode = JSON.stringify([row.scopeKey,p.experimentId,p.episodeId]);
      if (p.episodeId && p.experimentId && p.action && !episodes.has(episode)) {
        episodes.add(episode);
        // Counterfactual hash bucket only. Safety and live eligibility remain unknown.
        if (selectPolicyProposal({mode:'canary',scopeKey:row.scopeKey,experimentId:p.experimentId,episodeId:p.episodeId,
            candidateFraction:.05,eligible:true,baseline:{source:'rule',policyId:'baseline',revision:'1',action:'hold'},
            candidate:{source:'learned',policyId:p.policyId,revision:p.revision,action:p.action}}).selectedSource === 'learned') preview++;
      }
      continue;
    }
    if (row.kind === 'decision') { if (row.decision?.selected) counter.selected++; continue; }
    if (row.kind !== 'operation' || p.mode === 'shadow') continue;
    counter.submitted++;
    if (row.dispatch !== 'returned' || !row.executionId) continue;
    const w = witnesses.get(row.sourceId);
    const witnessed = row.terminal && w && w.scopeKey === row.scopeKey && w.sourceId === row.sourceId
      && w.executionId === row.executionId && typeof w.success === 'boolean'
      && !!w.evaluatorId && !!w.evaluatorRevision && !!w.evidenceRefs?.length;
    if (['running','partial','completed'].includes(row.phase ?? '') || witnessed) counter.executed++;
    if (witnessed) {
      const evaluator = JSON.stringify([w.evaluatorId,w.evaluatorRevision]);
      const bucket = counter.byEvaluator.get(evaluator) ?? {evaluatorId:w.evaluatorId,evaluatorRevision:w.evaluatorRevision,measured:0,successes:0};
      counter.byEvaluator.set(evaluator,bucket);
      counter.measured++; bucket.measured++;
      if (w.success) { counter.successes++; bucket.successes++; }
    }
  }
  return {byPolicy:[...policies.values()].map(v => ({...v,byEvaluator:[...v.byEvaluator.values()],goalSuccess:v.measured ? v.successes / v.measured : null})),
    motorCohortPreview:{fraction:.05,episodes:episodes.size,candidateBuckets:preview,eligibilityChecked:false,controlCalls:0}};
}
