import type { Bot } from 'mineflayer';
import { isPlainBoatEntityName } from './boat-entities.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';

type Step = { do: string; judgment: string | null };
type Hull = { id?: number; name?: string; uuid?: string };
export type BoatReturn = {
  dimension: string; entityId: number; boat: string;
  sailedAt?: number; pickedAt: number; before: number; after: number;
};

// Never turn an observation, leaving a boat at a berth or an optional pickup
// into a requirement to attack a hull. Only classify the agreed step, not the
// proposed completion text (which might silently change the success condition).
export function boatRequirement(step: Step): 'return' | 'voyage' | undefined {
  const text = step.do + '。' + (step.judgment ?? '');
  if (!/(?:船|竹筏|(?:^|[_\s])(?:boat|raft)s?\b)/iu.test(text) || /箱船|运输船|箱筏|chest[_ ](?:boat|raft)/iu.test(text)) return;
  const required = text.split(/[。；;\n]/u).some(clause => {
    if (/(?:是否|能否|可否|无需|不必|不要|不要求|不用|不回收|不收船|只需靠岸|可选|可不|视情况|可回收|按需|如果可行|(?:或|或者)(?:保留|留船|停泊)|\b(?:optional|whether|if possible|without|do not|or leave)\b)/iu.test(clause)) return false;
    return /收船|回收(?:原|同一|这|该|一艘|空|[\p{Script=Han}]{0,4}木)?(?:船|艇|竹筏)|(?:收回|捡回)(?:原|同一|该|木)?(?:船|竹筏)|回收(?:成功|完成|入包|进包|到背包|[，,！!\s]|$)|\b(?:recover|retrieve|pick up)(?: the| this| my| original| same)* (?:boat|raft)\b/iu.test(clause);
  });
  if (!required) return;
  return /航行|行船|划船|行驶|乘船|坐船|驾船|泛舟|过河|渡河|出海|试航|\b(?:sail|ride|row|pilot|cross)\b/iu.test(text) ? 'voyage' : 'return';
}

export function validBoatReturn(step: Step, r: BoatReturn | undefined, since: number, now: number): r is BoatReturn {
  const required = boatRequirement(step);
  return !!required && !!r && typeof r.dimension === 'string' && !!r.dimension
    && typeof r.boat === 'string' && isPlainBoatEntityName(r.boat) && Number.isSafeInteger(r.entityId)
    && Number.isSafeInteger(r.pickedAt) && r.pickedAt >= since && r.pickedAt <= now
    && Number.isSafeInteger(r.before) && r.before >= 0 && r.after === r.before + 1
    && (r.sailedAt === undefined ? required !== 'voyage'
      : Number.isSafeInteger(r.sailedAt) && r.sailedAt >= since && r.sailedAt <= r.pickedAt);
}

type Sample = { player: Bot['entity']; hull: Hull; id: number; name: string; uuid?: string;
  dimension: string; revision: number; sailedAt?: number; receipt?: BoatReturn };
const latest = new WeakMap<Bot, Sample>();

function sample(bot: Bot, hull: Hull): Sample | undefined {
  if (!Number.isSafeInteger(hull.id) || !isPlainBoatEntityName(hull.name) || !bot.entity) return;
  return {player: bot.entity, hull, id: hull.id!, name: hull.name!, uuid: hull.uuid,
    dimension: worldDimensionOf(bot), revision: readWorldIdentity(bot).revision};
}
function current(bot: Bot, s: Sample, hull: Hull) {
  return s.player === bot.entity && s.hull === hull && s.uuid === hull.uuid && s.id === hull.id
    && s.name === hull.name && s.dimension === worldDimensionOf(bot) && s.revision === readWorldIdentity(bot).revision;
}

/** At most one current voyage per body. A reused network ID is not the same hull. */
export function beginBoatLeg(bot: Bot, hull: Hull): (distance: number, currentHull: Hull | null) => void {
  const previous = latest.get(bot);
  const s = sample(bot, hull);
  latest.delete(bot);
  if (!s) return () => {};
  if (previous && !previous.receipt && current(bot, previous, hull)) s.sailedAt = previous.sailedAt;
  latest.set(bot, s);
  const start = Date.now();
  return (distance, currentHull) => {
    if (Number.isFinite(distance) && distance >= 1 && currentHull === hull &&
        current(bot, s, hull) && latest.get(bot) === s) s.sailedAt = start;
  };
}

/** Called only by native recovery after striking that hull, seeing it
 * disappear and finishing the pickup wait. Entity removal alone is not loot. */
export function observeBoatReturn(bot: Bot, hull: Hull, before: number, after: number): void {
  const last = latest.get(bot), s = sample(bot, hull);
  latest.delete(bot);
  if (!s || !Number.isSafeInteger(before) || before < 0 || after !== before + 1) return;
  const sailedAt = last && current(bot, last, hull) ? last.sailedAt : undefined;
  s.receipt = {dimension: s.dimension, entityId: s.id, boat: s.name, before, after, pickedAt: Date.now(),
    ...(sailedAt === undefined ? {} : {sailedAt})};
  latest.set(bot, s);
}

// A new launch or parking a different hull supersedes any unclaimed pickup.
export function supersedeBoatReturn(bot: Bot, parked?: object): void {
  const sample = latest.get(bot);
  if (sample && (sample.receipt || sample.hull !== parked)) latest.delete(bot);
}

export function lastBoatReturn(bot: Bot): BoatReturn | undefined {
  const s = latest.get(bot);
  return s?.receipt && current(bot, s, s.hull) ? {...s.receipt} : undefined;
}
