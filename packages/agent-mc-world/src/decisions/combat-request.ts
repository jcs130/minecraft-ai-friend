/** Compact inference input; the decision loop retains the complete frame for execution checks. */
import { nativeEngageIntent, type CombatDecisionFrame } from '../../core/combat-decision-types.ts';

/** A categorical option may refer to a compatible pair. No top-N probability heuristic. */
export function combatChoiceBindings(frame:CombatDecisionFrame,compatible=false):Record<string,number[]> {
  const bindings:Record<string,number[]>={keep:[]};
  frame.candidates.forEach((_c,i)=>{bindings[`option_${i}`]=[i];});
  if(compatible&&frame.battlefield.action.fighting){
    const cast=frame.candidates.findIndex(c=>c.kind==='cast');
    if(cast>=0)for(const [i,candidate]of frame.candidates.entries()){
      if(candidate.kind!=='step')continue;
      const count=Object.values(bindings).filter(indices=>indices.length>1).length;
      if(count>=2)break;
      bindings[`option_${frame.candidates.length+count}`]=[i,cast];
    }
  }
  return bindings;
}
export function combatRequest(frame: CombatDecisionFrame, config: { compatible?: boolean; passiveShadow?: boolean; priorAbstention?: {
  reason: string; count: number; elapsedMs: number; dispatched: boolean; bodyIdle: boolean; ownerReviewRequested: boolean;
} | null } = {}) {
  const b = frame.battlefield;
  // Only fold known, repeated controller instructions in passive sampling.
  // Each offered target and all structured inputs stay intact. No changes
  // for live policy, authored instructions, emergencies or mixed tactics.
  const brief = config.passiveShadow && !config.priorAbstention && !frame.program &&
    !frame.programDeferred && !frame.policy && !b.action.emergency && frame.candidates.length > 0 &&
    frame.candidates.every(c => {
      if (c.kind === 'retreat') return true;
      if (c.kind !== 'engage' || c.id !== 'engage_' + c.targetId) return false;
      const enemy = b.actors.find(a => a.entityId === c.targetId && a.uuid === c.uuid);
      return enemy?.relation === 'hostile' && enemy.lineOfSight &&
        enemy.distance != null && Number.isFinite(enemy.distance) && c.intent === nativeEngageIntent(enemy);
    });
  // Four significant digits keep tiny positive health positive; execution retains the original precision.
  const approximate = (value: number | null) => value === null ? null : Number(value.toPrecision(4));
  const health = (value: typeof b.self.health) => [approximate(value.current), approximate(value.max), value.source,
    value.updatedAtMs === null ? null : b.sampledAtMs - value.updatedAtMs];
  const criteria: Record<string, string> = { keep: b.action.fighting
    ? `Continue attacking${b.action.targetEntityId == null ? '' : ` entityId:${b.action.targetEntityId}`} and preserve combat movement.` : b.action.tracking
      ? 'Continue observing without attacking until the current lease expires; track renews it.'
      : b.action.followTarget ? `Continue the explicit follow task for ${b.action.followTarget}.`
        : b.action.taskId != null ? 'Continue the current body task.' : 'Remain idle; no body controller is running.' };
  const options: Record<string, unknown> = {};
  frame.candidates.forEach((candidate, index) => {
    const { id: _id, intent, ...parameters } = candidate;
    // UUID is checked locally against the fresh entity; the model chooses an option, not an identity.
    const { uuid: _uuid, ...primitive } = parameters as typeof parameters & { uuid?: string | null };
    const action = candidate.kind === 'method' ? { kind: 'method', method: candidate.id } : primitive;
    // The scorer must distinguish targets, directions, spells and authored methods.
    // Replacing every same-kind intent with one sentence made distinct choices indistinguishable.
    const binding = candidate.kind === 'engage' || candidate.kind === 'track' ? ` Target entityId:${candidate.targetId}.`
      : candidate.kind === 'cast' ? ` Spell:${candidate.spell}.`
        : candidate.kind === 'method' ? ` Method:${candidate.id}.`
          : candidate.kind === 'step' ? ` Step:${candidate.id}.` : '';
    const enemy = brief && candidate.kind === 'engage'
      ? b.actors.find(a => a.entityId === candidate.targetId && a.uuid === candidate.uuid) : undefined;
    criteria[`option_${index}`] = (enemy ? nativeEngageIntent(enemy, true) : intent) + binding;
    options[`option_${index}`] = action;
  });
  const questions: Record<string, { type: 'choice'; instructions: string; criteria: Record<string,string> }> = {
    tactic: { type:'choice', instructions:brief
      ? 'Prioritize survival and confirmed allies (not just proximity). Keep effective actions. Idle watching is not fighting. Engage uses melee or ready ranged, rechecks movement and resumes paused work. Live state wins. Health≈[current,max,source,ageMs], null unknown, blocked unavailable.'
      : 'Choose for survival, confirmed allies, or a short safe idle stroll when offered; keep an effective action. Engage uses the equipped combat controller (melee or a ready ranged weapon); it does not mean melee-only. Track only observes and never attacks. If the body is idle with a visible hostile, observing is not combat progress. Health≈[current,max,source,ageMs]; null=unknown; blocked=cannot execute. Proximity does not establish allies.'
      + ' Live action state is authoritative; an authored tactic may contain outdated assumptions about an owned route or melee-only engage. When enemies remain but no target is visible, an offered search investigates a short checked corridor and observes again; remaining count does not reveal their positions.'
      + (frame.policy ? '\nAgent tactic: '+frame.policy.instructions : ''), criteria },
  };
  for(const [key,indices]of Object.entries(combatChoiceBindings(frame,config.compatible))){
    if(indices.length<2)continue;
    const refs=indices.map(i=>`option_${i}`);
    criteria[key]=`Combine ${refs.join(' and ')} while continuing the current attack.`;
    options[key]={kind:'combination',actions:refs};
  }
  // Evaluation-only requests do not need unconfigured spells that cannot be
  // selected. Preserve authored contexts, every candidate and all unknowns.
  let skills = frame.skills;
  if (config.passiveShadow && !frame.program && !frame.programDeferred && !frame.policy &&
      !frame.candidates.some(c => c.kind === 'method')) {
    const offered = new Set(frame.candidates.flatMap(c => c.kind === 'cast' ? [c.spell] : []));
    skills = frame.skills.filter(s => s.configured !== false || offered.has(s.spell));
  }
  const omitted = frame.skills.length - skills.length;
  return { state: {
    ...(config.priorAbstention ? { priorAbstention: config.priorAbstention } : {}),
    ...(frame.survival ? {survival: frame.survival} : {}),
    ...(frame.loadout ? { loadout: frame.loadout } : {}),
    ...(frame.programDeferred ? { programDeferred: frame.programDeferred } : {}),
    ...(frame.policy?.selection ? { programSelection: frame.policy.selection } : {}),
    battlefield: { dimension: b.dimension,...(b.world?{world:b.world.key}:{}),
      self: { entityId: b.self.entityId, health: health(b.self.health), food: b.self.food,
        ...(frame.candidates.some(candidate => candidate.kind === 'step'||candidate.kind==='search')
          ? { position: b.self.position.map(value => Math.round(value * 10) / 10) } : {}), equipment: b.self.equipment ?? null },
      action: b.action,
      ...(b.searchObjective?{searchObjective:{key:b.searchObjective.key,remaining:b.searchObjective.remaining,ageMs:b.sampledAtMs-b.searchObjective.observedAtMs}}:{}),
      ...(b.clues?.length?{clues:b.clues.map(clue=>clue.source==='sound-packet'
        ?{source:clue.source,kind:clue.kind,direction:clue.direction,distance:clue.distance,ageMs:b.sampledAtMs-clue.heardAt}
        :{source:clue.source,key:clue.key,lastSeenPosition:clue.position,ageMs:b.sampledAtMs-clue.seenAt})}:{}),
      actors: b.actors.map(actor => ({ entityId: actor.entityId, type: actor.type,
        ...((actor.customName || actor.identity) && actor.label ? {displayLabel:actor.label.slice(0,220)} : {}),
        relation: actor.relation, relationSource: actor.relationSource, health: health(actor.health),
        distance: actor.distance, height: actor.position ? Math.round((actor.position[1] - b.self.position[1]) * 10) / 10 : null,
        lineOfSight: actor.lineOfSight, targetEntityId: actor.targetEntityId })),
      omitted: b.omitted,
    },
    mana: approximate(frame.mana), skills: skills.map(({ block, ...skill }) => ({ ...skill, blocked: block !== null })),
    options, omittedCandidates: frame.omittedCandidates,
    ...(omitted ? { skillsOmitted: omitted + (frame.skillsOmitted ?? 0) } : {}),
  }, questions };
}
