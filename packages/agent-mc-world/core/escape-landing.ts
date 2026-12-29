import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type { Cell } from './geometry.ts';
import { cellText, dimensionOf, feetOf } from './cell-facts.ts';
import { nativeWorldEpoch, readWorldIdentity } from './world-scope.ts';
import type { WorksBook } from './works.ts';
import { observedBlock } from './perception-sight.ts';

interface Landing {
  epoch: string;
  command: string;
  confirmed?: { cell: Cell; until: number };
  stationary?: { cell: Cell; count: number; at: number; health: number };
}

// Connection-local. A send or a forced position correction alone is not an arrival.
const recent = new WeakMap<Bot, Landing>();
const STILL_MS = 90_000;
const LANDING_MS = 30 * 60_000;
const sameCell = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y && a.z === b.z;
function previous(bot: Bot): Landing | undefined {
  const entry = recent.get(bot);
  return entry && entry.epoch === nativeWorldEpoch(bot) ? entry : undefined;
}

export function recordEscapeLanding(bot: Bot, command: string, result: {
  status: string; sent: boolean; movement?: { forced: boolean; distance?: number; changedWorld: boolean };
}, now = Date.now()): void {
  const epoch = nativeWorldEpoch(bot);
  if (!epoch || !bot.entity?.position || !command || !result.sent || !result.movement) return;
  const old = previous(bot);
  const entry: Landing = old?.command === command ? old : { epoch, command };
  const cell = feetOf(bot);
  const { forced, changedWorld, distance } = result.movement;
  const last = entry.stationary;
  entry.stationary = undefined;
  if (result.status === 'arrived' && forced && (changedWorld || (distance ?? 0) >= 8)) {
    entry.confirmed = { cell, until: now + LANDING_MS };
  } else if (result.status === 'unconfirmed' && !changedWorld && distance !== undefined && distance < 0.5) {
    const consecutive = last && sameCell(last.cell,cell) && now >= last.at && now-last.at < STILL_MS;
    entry.stationary = { cell, count: consecutive ? last.count+1 : 1, at: now, health: bot.health };
  }
  recent.set(bot,entry);
}

export function recentLanding(bot: Bot, now = Date.now()): Cell | null {
  const point = previous(bot)?.confirmed;
  return point && now < point.until ? point.cell : null;
}

/** Suppress only identical, stationary attempts. An actual hazard always takes precedence. */
export function repeatAtSameCell(bot: Bot, command: string, now = Date.now()): boolean {
  const entry = previous(bot), last = entry?.stationary;
  return !!last && entry?.command === command && last.count >= 2 &&
    now >= last.at && now-last.at < STILL_MS && bot.health >= last.health && bot.health > 8 &&
    sameCell(last.cell,feetOf(bot));
}

const reopenable = /^(?:dirt|grass_block|coarse_dirt|cobblestone|cobbled_deepslate|stone|netherrack)$/;
const quietUntil = new WeakMap<Bot,{ key: string; until: number }>();

/** Only visible, adjacent cells placed manually in this native world, without a site binding.
 * A lead to inspect, never removal permission or a claim that the other side is clear. */
export function recentWallHint(bot: Bot, works: WorksBook, now = Date.now()): string {
  const { key: world } = readWorldIdentity(bot);
  if (!world || !works?.isVerifiedOwn || !bot.entity?.position || typeof bot.blockAt !== 'function') return '';
  const dim = dimensionOf(bot), start = feetOf(bot);
  const paths: Array<{ label: string; cells: Cell[]; at: number }> = [];
  for (const [label, dx, dz] of [['北',0,-1],['东',1,0],['南',0,1],['西',-1,0]] as const) {
    const cells: Cell[] = [];
    let valid = true, at = now;
    for (const y of [start.y+1,start.y]) {
      const x = start.x+dx, z = start.z+dz;
      const pos = new Vec3(x,y,z);
      const block = bot.blockAt(pos);
      if (!block) { valid=false; break; }
      if (['air','cave_air','void_air'].includes(block.name)) continue;
      const note = works.at(dim,x,y,z);
      if (!reopenable.test(block.name) || !note || note.kind !== 'built' || note.site ||
          !Number.isFinite(note.at) || note.at > now || now - note.at > LANDING_MS ||
          !works.isVerifiedOwn(dim,x,y,z,block.name,world) || !observedBlock(bot,pos)) {
        valid=false; break;
      }
      at = Math.min(at,note.at);
      cells.push({x,y,z});
    }
    if (valid && cells.length) paths.push({label,cells,at});
  }
  paths.sort((a,b)=>a.cells.length-b.cells.length || b.at-a.at);
  const best = paths[0];
  if (!best) return '';
  const location = best.cells.map(cellText).join('、');
  const key = JSON.stringify([nativeWorldEpoch(bot), location,best.at]);
  const last = quietUntil.get(bot);
  if (last?.key === key && now < last.until) return '';
  quietUntil.set(bot,{key,until:now+60_000});
  return '自建账本核实' + best.label + '面' + location + '为近半小时自放，另一侧未核实。仅确认误封且安全可拆时逐格 excavate(at,built:"remove")，应急 tool:"hand" 可能损失掉落。';
}
