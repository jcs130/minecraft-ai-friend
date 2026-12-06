import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { AIR_NAMES } from './cell-facts.ts';
import { isPlainBoatEntityName } from './boat-entities.ts';
import { nearestHostileWithin, nearestRangedHostileWithin } from './melee.ts';
import { assertMovementAllowed } from './movement-pace.ts';
import { checkAbort, sleep, type SkillContext } from './skill-context.ts';
import { groundInputSequence } from './skills-control.ts';
import { dryLanding } from './travel.ts';
import { readWorldIdentity } from './world-scope.ts';

const radius = 3.5;
const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x-b.x, a.z-b.z);

// Only a level bank beside one or two source-water blocks over a known solid floor.
// Check the swept player's width, not only the line between the two cell centres.
function corridor(bot: Bot, bank: Vec3, end: Vec3): boolean {
  const length = distance(bank,end);
  if (!Number.isFinite(length) || length > radius || !dryLanding(bot,bank.floored())) return false;
  const visited = new Set<string>();
  const steps = Math.max(1,Math.ceil(length*8));
  for (let i = 0; i <= steps; i++) for (const dx of [-.31,.31]) for (const dz of [-.31,.31]) {
    const p = new Vec3(Math.floor(bank.x+(end.x-bank.x)*i/steps+dx),Math.floor(bank.y),
      Math.floor(bank.z+(end.z-bank.z)*i/steps+dz));
    const key = p.x+','+p.z;
    if (visited.has(key)) continue;
    visited.add(key);
    for (const y of [0,1,2]) if (!AIR_NAMES.has(bot.blockAt(p.offset(0,y,0),false)?.name ?? '')) return false;
    for (let depth = 1; depth <= 3; depth++) {
      const b = bot.blockAt(p.offset(0,-depth,0),false);
      if (!b || b.isWaterlogged) return false;
      if (b.name === 'water' && Number(b.getProperties?.().level ?? b.metadata) === 0 && depth < 3) continue;
      if (b.boundingBox !== 'block' || /magma|cactus|campfire|powder_snow|lava|fire|honey|slime/.test(b.name)
        || !b.shapes?.some(box => box.join(',') === '0,0,0,1,1,1')) return false;
      break;
    }
  }
  return true;
}

/** Caller correlates the sole fresh, matching hull drop. Never search for another item.
 * One reversible input sequence in the existing task. Inventory confirmation stays with the caller.
 */
export async function tryBoatShorePickup(bot: Bot, bank: Vec3, drop: Bot['entities'][number],
  ctx: SkillContext, active: () => boolean, collected: () => boolean): Promise<string> {
  checkAbort(ctx);
  const player = bot.entity, world = readWorldIdentity(bot);
  if (!player?.position || !world.key || !player.onGround || !player.position.floored().equals(bank.floored())
    || !drop?.position || !drop.isValid || !bot.physicsEnabled || typeof bot.lookAt !== 'function'
    || (['forward','back','left','right','jump','sneak','sprint'] as const)
      .some(k => bot.getControlState?.(k) || bot.controlState?.[k])) return '';
  const start = player.position.clone(), target = drop.position.clone(), id = drop.id, uuid = drop.uuid;
  const item = drop.getDroppedItem?.()?.name;
  const length = distance(start,target);
  if (!isPlainBoatEntityName(item) || !(length > .1 && length <= radius)
    || !corridor(bot,start,target) || collected()) return '';
  const dx = (target.x-start.x)/length, dz = (target.z-start.z)/length;
  const along = (p: Vec3) => (p.x-start.x)*dx+(p.z-start.z)*dz;
  const aside = (p: Vec3) => Math.abs((p.z-start.z)*dx-(p.x-start.x)*dz);
  const sameDrop = () => bot.entities[id] === drop && drop.isValid && drop.uuid === uuid
    && drop.getDroppedItem?.()?.name === item && distance(start,drop.position) <= radius
    && aside(drop.position) < .75 && along(drop.position) > 0
    && drop.position.y >= Math.floor(start.y)-2 && drop.position.y < start.y+1.5;
  const safe = () => {
    const now = readWorldIdentity(bot);
    return !ctx.signal?.aborted && bot.entity === player && world.key === now.key && world.revision === now.revision
      && !(bot as Bot & {vehicle?:object}).vehicle && !bot.pathfinder?.goal && !bot.currentWindow
      && bot.health > 6 && !(Number(player.metadata?.[0] ?? 0) & 1)
      && !(typeof bot.oxygenLevel === 'number' && bot.oxygenLevel >= 0 && bot.oxygenLevel < 10)
      && !nearestHostileWithin(bot,8) && !nearestRangedHostileWithin(bot,16) && active();
  };
  if (!safe() || !sameDrop()) return '';
  assertMovementAllowed(bot,target);
  const began = Date.now();
  const dry = () => player.onGround && player.position.floored().equals(start.floored()) && dryLanding(bot,start.floored());
  return groundInputSequence(bot,ctx,async input => {
    let aimTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const aimed = await Promise.race([
        Promise.resolve(bot.lookAt(new Vec3(target.x,start.y+1.5,target.z),true)).then(() => true),
        new Promise<boolean>(resolve => { aimTimer = setTimeout(() => resolve(false),300); }),
      ]);
      if (!aimed) return '';
    } finally { clearTimeout(aimTimer); }
    input.check();
    if (!safe() || !sameDrop() || collected() || !dry() || Date.now()-began >= 800) return '';
    let returning = false;
    for (let tick=0; tick<46 && Date.now()-began < 2300; tick++) {
      input.check();
      const pos = player.position;
      if (!safe() || aside(pos) > .55 || !corridor(bot,start,pos)) break;
      assertMovementAllowed(bot);
      if (!returning) returning = collected() || !sameDrop() || Date.now()-began >= 850
        || along(pos) >= 2.55 || !corridor(bot,start,drop.position);
      if (returning) {
        if (dry()) break;
        // Release both keys when above the bank to avoid jumping past it.
        const overBank = pos.y >= start.y-.01 && Math.floor(pos.x) === Math.floor(start.x)
          && Math.floor(pos.z) === Math.floor(start.z) && along(pos) < .12;
        input.keys(overBank ? [] : along(pos) > .05 ? ['back','jump'] : ['jump']);
      } else {
        // Coast near the item until native pickup, loss or the return deadline.
        input.keys(along(drop.position)-along(pos) > .65 ? ['forward'] : []);
      }
      await sleep(50);
    }
    input.check();
    return bot.entity === player && readWorldIdentity(bot).revision === world.revision && dry()
      ? '浅水近取结束，已在原岸站稳。' : '浅水近取结束，未确认回到原岸，先核对落脚。';
  });
}
