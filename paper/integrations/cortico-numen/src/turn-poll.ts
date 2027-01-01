import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createTurnPoll, type TurnPollSignals } from 'agent-mc-world/autonomy';

type Row = Record<string, unknown>;
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Row : undefined;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const polls = createTurnPoll(sha256);
const worldKey = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_.-]+:[a-z0-9_./-]{1,96}$/.test(v);
const requestId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{8,48}$/.test(v);
const coordinate = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) <= 30_000_000;

// Only a verified empty list is a repeatable read. Quotes replace previous
// offers on the server, and failures must keep Cortico's failed-tool semantics.
export function emptyRecycleList(op:Row,r:Row) {
  const line=record(op.args)?.line, data=record(r.data), receipt=record(data?.receipt);
  return op.op==='act' && op.verb==='command' && typeof line==='string'
    && /^\/mycli trade recycle list(?: 1)?(?: --json)?$/.test(line)
    && requestId(op.request_id) && r.request_id===op.request_id && r.verb==='command'
    && r.status==='completed' && r.terminal===true && !r.dispatch_skipped
    && data?.kind==='gameplay_command' && data.reason==='recycle_empty'
    && receipt?.type==='MC_ARENA_ECONOMY' && receipt.action==='list' && receipt.total===0
    && Array.isArray(receipt.eligibleSlots) && !receipt.eligibleSlots.length;
}

// This is the receipt of a READ. A successful lookup that says "unknown"
// does not settle the travel. Never use this key to wait for a background
// event, rotate a failed tool, skip dispatch or modify the receipt.
export function commandReadScope(op: Row, r: Row): string | undefined {
  const args = record(op.args), line = args?.line, data = record(r.data);
  if (op.op !== 'act' || op.verb !== 'command' || !args || Object.keys(args).length !== 1
      || typeof line !== 'string' || !requestId(op.request_id) || r.request_id !== op.request_id
      || r.verb !== 'command' || r.status !== 'completed' || r.terminal !== true || r.dispatch_skipped
      || r.retry_allowed !== false || typeof r.text !== 'string' || !r.text || r.text.length > 4096
      || /[\r\n]/.test(r.text) || data?.id !== op.request_id || data.state !== 'partial'
      || Object.keys(data).some(k => k !== 'id' && k !== 'state')) return;
  const skill = /^\/mycli skills info ([a-z0-9_-]{1,64})$/.exec(line);
  if (skill && r.text.startsWith('[技能] ') && r.text.includes('（' + skill[1] + '）'))
    return 'skill:' + skill[1];
  const id = /^\/mycli goto result ([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})(?: --json)?$/.exec(line)?.[1];
  const tag = 'MC_TRAVEL_REQUEST ';
  if (!id || !r.text.startsWith(tag)) return;
  let row: Row | undefined;
  try { row = record(JSON.parse(r.text.slice(tag.length))); } catch { return; }
  if (row?.schemaVersion === 1 && row.requestId === id && row.status === 'unknown'
      && row.reason === 'request_not_found' && row.terminal === false && row.retryable === false
      && row.arrival == null && row.spentMana == null)
    return 'travel_read:' + id;
}

interface Sequence {
  id: string;
  accepted: boolean;
  steps: {skill: string; id: string; goto?: Row}[];
  index: number;
  world?: string;
  generation?: string;
  sample?: {at:number; x:number; z:number} | false;
}

// The parent sequence is the only Numen operation with a guaranteed result
// event. The child journal may still say "unknown" while body.act is pending.
// That field, a direct move or a cached journal entry alone cannot arm a wait.
function currentStep(job: Sequence, receipt: Row) {
  const done = receipt.steps_completed, outcomes = receipt.outcomes;
  if (receipt.request_id !== job.id || receipt.status !== 'accepted' || receipt.terminal !== false
      || receipt.reason != null || typeof done !== 'number' || !Number.isSafeInteger(done)
      || done < job.index || done >= job.steps.length || !Array.isArray(outcomes)
      || outcomes.length !== done + 1) return;
  for (let i = 0; i <= done; i++) {
    const child = outcomes[i], expected = job.steps[i];
    if (child?.request_id !== expected.id || child.skill !== expected.skill
        || child.status !== (i === done ? 'accepted' : 'completed')) return;
  }
  // Today the only in-flight child with a positive admission is a hosted walk.
  const step = job.steps[done].goto, child = outcomes[done], origin = child.origin_scene;
  // Horizontal distance cannot establish a verified vertical leg.
  if (!step || step.viaLadder !== undefined || !worldKey(child.dimension) || child.dimension !== origin?.dimension
      || !Array.isArray(origin.block) || origin.block.length !== 3 || !origin.block.every(coordinate)
      || !Array.isArray(step.at) || step.at.length !== 3) return;
  if (typeof step.dimension === 'string') {
    const world = step.dimension.includes(':') ? step.dimension : 'minecraft:' + step.dimension;
    if (world !== child.dimension) return;
  }
  const destination = step.at.map((axis:unknown, i:number) =>
    typeof axis === 'string' && /^~(?:[+-]?[0-9]{1,8})?$/.test(axis)
      ? origin.block[i] + Number(axis.slice(1)) : axis);
  if (!destination.every(coordinate)) return;
  const [x,y,z] = destination;
  const target: Row = {x,y,z};
  for (const field of ['radius','walkOnly','room']) if (step[field] !== undefined) target[field] = step[field];
  if (!isDeepStrictEqual(child.target, target)) return;
  return {index:done, world:child.dimension as string, target, destination, origin:origin.block};
}

/** One instance per controlled body. No events, requests or timers are created
 * here. An old response must still reach the caller but carries no wait hint. */
export class NumenTurnPoll {
  private body = '';
  private run = randomUUID();
  private calls = new WeakMap<Row, number>();
  private sequence?: Sequence;

  bind(body:unknown) {
    this.reset();
    this.body = typeof body === 'string' ? body.trim() : '';
  }

  reset() {
    this.calls = new WeakMap();
    this.sequence = undefined;
    this.run = randomUUID();
  }

  ended(receipt:unknown) {
    if (this.sequence && record(receipt)?.request_id === this.sequence.id) this.reset();
  }

  submitted(op:Row, now = Date.now()) {
    if (!this.body) return;
    if (op.op === 'skill_submit') {
      this.reset();
      const id = op.request_id;
      if (!requestId(id) || !Array.isArray(op.steps) || !op.steps.length || op.steps.length > 6
          || op.steps.some(s => typeof s?.skill !== 'string')) return;
      this.sequence = {id, accepted:false, index:0, steps:op.steps.map((s,i) => ({
        skill:s.skill, id:'csk_' + sha256(id + ':' + (i + 1)).slice(0,36),
        goto:s.skill === 'goto' ? s : undefined,
      }))};
    } else if (op.op === 'act' && op.verb === 'stop') {
      this.reset();
      return;
    }
    this.calls.set(op, now);
  }

  receipt(op:Row, raw:unknown, now = Date.now()): TurnPollSignals | undefined {
    const started = this.calls.get(op);
    this.calls.delete(op);
    const r = record(raw), job = this.sequence;
    if (!r || !this.body || started == null || !Number.isFinite(now - started)
        || started > now || now - started > 5000) return;
    if (op.op === 'skill_submit') {
      if (job && r.request_id === job.id && job.id === op.request_id && r.status === 'accepted'
          && r.terminal === false && r.steps_completed === 0 && Array.isArray(r.outcomes)
          && r.outcomes.length === 0 && r.reason == null) job.accepted = true;
      return;
    }
    if (op.op === 'status') return this.status(r, started, now);
    const scope = !job && commandReadScope(op, r);
    if (scope) return {repeatReadKey:sha256(JSON.stringify([this.run,this.body,scope]))};
    if (emptyRecycleList(op,r)) {
      return {repeatReadKey:sha256(JSON.stringify([this.run,this.body,'recycle_empty']))};
    }
    if (op.op === 'act' && op.verb === 'native' && op.name === 'survey') {
      const s = record(record(r.data)?.survey), args = record(op.args);
      if (!requestId(op.request_id) || op.request_id !== r.request_id || r.status !== 'completed'
          || r.terminal !== true || r.verb !== 'native' || !s || !args || !worldKey(s.dimension)) return;
      const ladders = record(s.ladders);
      if (args.ladders === true ? !ladders || ladders.limited !== false ||
          !['found','no_findings'].includes(String(ladders.state)) : !Array.isArray(s.groundRowsNorthFirst)) return;
      return this.readKey(s.dimension, {read:'survey', ladders:args.ladders === true}, s.origin);
    }
    if (!job?.accepted || (op.op !== 'skill_status' && op.op !== 'result')) return;
    if (op.request_id !== job.id && !(op.op === 'skill_status' && op.request_id === undefined)) return;
    if (r.request_id !== job.id) return;
    if (r.terminal !== false || r.status !== 'accepted') {
      this.reset();
      return;
    }
    // An unresolved child in the journal is NOT an admission. Only the
    // matching live parent can promise to emit a skill_result after its
    // ongoing call. This is a yield hint, never an effect or completion.
    if ('waitingForCall' in r) {
      const w=record(r.waitingForCall), i=r.steps_completed, outcomes=r.outcomes;
      if (!w || r.reason!=null || typeof i!=='number' || !Number.isSafeInteger(i)
          || i<job.index || i>=job.steps.length || !Array.isArray(outcomes) || outcomes.length!==i+1
          || w.parentId!==job.id || w.childId!==job.steps[i].id || w.stepIndex!==i
          || w.event!=='numen.skill_result' || w.skill!==job.steps[i].skill
          || (w.skill!=='craft' && w.skill!=='use') || !worldKey(w.worldKey)
          || (job.world && job.world!==w.worldKey)
          || typeof w.generation!=='string' || !/^[a-f0-9]{64}$/.test(w.generation)
          || (job.generation && job.generation!==w.generation)) return;
      for(let j=0;j<=i;j++) {
        if (outcomes[j]?.request_id!==job.steps[j].id || outcomes[j].skill!==job.steps[j].skill
            || outcomes[j].status!==(j===i?'unknown':'completed')) return;
      }
      job.index=i;
      job.world=w.worldKey;
      job.generation=w.generation;
      return polls.runningTaskPoll({run:this.run,scope:{scope:this.body,world:w.worldKey},
        id:job.id,stepIndex:i,skill:w.skill,emitsTerminalEvent:true,observedAt:started,
        context:[w.childId,w.generation]},now);
    }
    const current = currentStep(job, r);
    if (!current || (job.world && job.world !== current.world)) return;
    if (current.index !== job.index) job.sample = undefined;
    job.index = current.index;
    job.world = current.world;
    if (job.sample === false) return;
    const sample = job.sample && now - job.sample.at <= 2500 && job.sample.at <= now + 1000 ? job.sample : undefined;
    return polls.runningTaskPoll({
      run:this.run, scope:{scope:this.body, world:job.world}, emitsTerminalEvent:true,
      observedAt:started, id:job.id, stepIndex:current.index, skill:'goto',
      context:[op.request_id, current.target, current.origin],
      travel:{destination:current.destination, position:sample},
    }, now);
  }

  private readKey(world:string, args:Row, anchor:unknown) {
    const repeatReadKey = polls.observationKey(this.run, {scope:this.body, world}, args, anchor);
    if (repeatReadKey) return {repeatReadKey};
  }

  private status(r:Row, started:number, now:number) {
    const job = this.sequence;
    if (job) job.sample = false;
    const snap = record(r.snapshot), health = record(r.health), pos = record(snap?.position);
    if (!snap || !pos || !worldKey(snap.dimension) || snap.life_state !== 'alive'
        || r.body !== this.body || r.control !== 'ready' || health?.connected !== true
        || health.lifecycle !== 'ready' || typeof snap.sampled_at !== 'string') return;
    const at = Date.parse(snap.sampled_at);
    if (!Number.isFinite(at) || at < Math.max(started - 1000, now - 2500) || at > now + 1000
        || !coordinate(pos.x) || !coordinate(pos.y) || !coordinate(pos.z)) return;
    // Do not infer movement from time, target, origin or a previous world.
    // A live position is used only on a subsequent verified running queue read.
    if (typeof snap.health === 'number' && snap.health > 10 && typeof snap.food === 'number'
        && snap.food > 6 && Array.isArray(snap.entities) && !snap.entities.length) {
      if (job?.accepted && (!job.world || snap.dimension === job.world)) {
        job.world = snap.dimension;
        job.sample = {at,x:pos.x,z:pos.z};
      }
      return this.readKey(snap.dimension, {read:'status'}, [pos.x,pos.y,pos.z]);
    }
  }
}
