import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { cellKeyOf, cellText, feetOf } from './cell-facts.ts';
import { BLOCK_FACES, type Cell } from './geometry.ts';
import { clearObservationRay, currentEyeHeight, entityObservationScope, observedBlock } from './perception-sight.ts';
import { worldDimensionOf } from './world-scope.ts';

const ROOF_MATERIALS = new Set([
  'stone', 'deepslate', 'tuff', 'dripstone_block', 'calcite', 'granite', 'andesite',
  'diorite', 'dirt', 'sandstone', 'red_sandstone', 'netherrack', 'blackstone', 'basalt',
]);
const HORIZONTAL_FACES = [BLOCK_FACES.north, BLOCK_FACES.south, BLOCK_FACES.west, BLOCK_FACES.east];
const RECENT_DISCOVERY_MS = 2 * 60_000;
const RECENT_DISCOVERY_LIMIT = 48;

export interface UndergroundDiscovery {
  kind: 'opening' | 'possible-mineshaft';
  at: Cell;
  observedFrom: Cell;
  evidence: { at: Cell; name: string }[];
  drop?: true;
}

export function isMineRail(name: string): boolean {
  return name === 'rail';
}

export function isMineshaftSupport(name: string): boolean {
  return /^(oak|dark_oak)_(fence|planks)$/.test(name);
}

const air = (name: string) => name === 'air' || name === 'cave_air';
const dryOpening = (name: string) => air(name) || isMineRail(name);

/** A small local survey from the bot's actual eyes. No speculative access or origin inference. */
export function visibleUndergroundDiscoveries(bot: Bot): UndergroundDiscovery[] {
  if (!bot.entity?.position || typeof bot.blockAt !== 'function') return [];
  const here = feetOf(bot);
  const p = bot.entity.position;
  const eye = { x: p.x, y: p.y + currentEyeHeight(bot), z: p.z };
  const { range } = entityObservationScope(bot);
  const read = (at: Cell, accepts: (name: string) => boolean, point?: Cell) => {
    const block = bot.blockAt(new Vec3(at.x, at.y, at.z), false);
    if (!block || !accepts(block.name)) return null;
    const visible = point
      ? Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z) <= range && clearObservationRay(bot, eye, point)
      : observedBlock(bot, at);
    return visible ? { at, name: block.name } : null;
  };
  const underRock = [2, 3].some(dy => read({ ...here, y: here.y + dy }, name => ROOF_MATERIALS.has(name)));
  const found: UndergroundDiscovery[] = [];
  for (const [dx, , dz] of HORIZONTAL_FACES) {
    const cell = (depth: number, height = 0, side = 0): Cell => ({
      x: here.x + dx * depth - dz * side, y: here.y + height, z: here.z + dz * depth + dx * side,
    });
    const readInsideEdge = (depth: number, height: number, side: number, accepts: (name: string) => boolean) => {
      const at = cell(depth, height, side);
      // The near portion of an air cell can be visible beyond a narrow doorway
      // even if a center ray grazes the jamb. This remains a strict eye ray.
      return read(at, accepts, { x: at.x + 0.5 + dz * side * 0.25, y: at.y + 0.5, z: at.z + 0.5 - dx * side * 0.25 });
    };
    const mouth = read(cell(1), dryOpening);
    if (!mouth || !read(cell(1, 1), air)) continue;
    if (!underRock && ![2, 3].some(dy => read(cell(1, dy), name => ROOF_MATERIALS.has(name)))) continue;
    // Confirm a wider empty area below the lip. A single unverified floor cell
    // or a one-cell shaft does not establish a larger opening.
    const lipVoid = read(cell(1, -1), air);
    const lower = lipVoid && read(cell(2, -2), air);
    const lowerEdge = lower && (readInsideEdge(2, -2, -1, air) ?? readInsideEdge(2, -2, 1, air));
    if (lipVoid && lower && lowerEdge) {
      found.push({ kind: 'opening', at: mouth.at, observedFrom: here, evidence: [mouth, lipVoid, lower, lowerEdge], drop: true });
      continue;
    }

    const middle = read(cell(2), dryOpening);
    const deep = read(cell(3), dryOpening);
    if (!middle || !deep || !read(cell(3, 1), air)) continue;

    const rails = [mouth, middle, deep].filter(block => isMineRail(block.name));
    if (rails.length >= 2) {
      let support = null;
      for (const depth of [1, 2, 3]) {
        support = read(cell(depth, 2), isMineshaftSupport)
          ?? read(cell(depth, 0, -1), isMineshaftSupport)
          ?? read(cell(depth, 0, 1), isMineshaftSupport);
        if (support) break;
      }
      if (support) {
        found.push({ kind: 'possible-mineshaft', at: mouth.at, observedFrom: here, evidence: [...rails, support] });
        continue;
      }
    }

    // A visible second lane beyond the mouth distinguishes a wider opening
    // from a one-block-wide cut.
    for (const side of [-1, 1]) {
      const edge = readInsideEdge(3, 0, side, dryOpening);
      if (!edge || !readInsideEdge(3, 1, side, air)) continue;
      found.push({ kind: 'opening', at: mouth.at, observedFrom: here, evidence: [mouth, deep, edge] });
      break;
    }
  }
  return found;
}

interface ReportedDiscovery {
  world: string;
  cue: UndergroundDiscovery;
  atMs: number;
}

const recentByConnection = new WeakMap<Bot, ReportedDiscovery[]>();

function covers(a: UndergroundDiscovery, b: UndergroundDiscovery): boolean {
  // Let a later rail/support observation refine an opening already seen here.
  return (a.kind === b.kind || a.kind === 'possible-mineshaft')
    && Math.hypot(a.at.x - b.at.x, a.at.z - b.at.z) <= 5 && Math.abs(a.at.y - b.at.y) <= 2;
}

/** Collect at actual movement checkpoints, then attach at most one cue to the outcome. */
export class UndergroundDiscoveryTracker {
  readonly #world: string;
  readonly #initial: UndergroundDiscovery[];
  #cue?: UndergroundDiscovery;

  constructor(private readonly bot: Bot) {
    this.#world = worldDimensionOf(bot);
    this.#initial = visibleUndergroundDiscoveries(bot);
  }

  sample(newCuts?: ReadonlySet<string>, blockedFooting?: Cell): void {
    if ((!blockedFooting && this.#cue?.kind === 'possible-mineshaft') || this.#world !== worldDimensionOf(this.bot)) return;
    const now = Date.now();
    const reported = recentByConnection.get(this.bot) ?? [];
    for (const cue of visibleUndergroundDiscoveries(this.bot)) {
      const blockingDrop = blockedFooting && cue.drop && cue.at.x === blockedFooting.x
        && cue.at.z === blockedFooting.z && Math.abs(cue.at.y - blockedFooting.y) <= 1;
      if (this.#cue && cue.kind === 'opening' && !blockingDrop) continue;
      // The current cut may expose the mouth. Interior evidence must predate it.
      if (newCuts && cue.evidence.slice(1).some(block => newCuts.has(cellKeyOf(block.at)))) continue;
      if ((!blockingDrop && this.#initial.some(initial => covers(initial, cue))) || reported.some(entry =>
        entry.world === this.#world && now - entry.atMs < RECENT_DISCOVERY_MS && covers(entry.cue, cue))) continue;
      this.#cue = cue;
      if (blockingDrop) break;
    }
  }

  receiptNote(): string | null {
    const cue = this.#cue;
    if (!cue || this.#world !== worldDimensionOf(this.bot)) return null;
    this.#cue = undefined;
    const now = Date.now();
    const recent = (recentByConnection.get(this.bot) ?? []).filter(entry => now - entry.atMs < RECENT_DISCOVERY_MS);
    recent.push({ world: this.#world, cue, atMs: now });
    recentByConnection.set(this.bot, recent.slice(-RECENT_DISCOVERY_LIMIT));
    const observed = cue.kind === 'possible-mineshaft' ? '可见轨道和木支架，疑似矿井' : '可见有进深的地下开口';
    const drop = cue.drop ? '，入口下有可见落差' : '';
    return `沿途线索 ${this.#world} ${cellText(cue.at)}：${observed}${drop}。\n`
      + `可在安全节点用 mc_observe {"mode":"sites","sites":[[${cellKeyOf(cue.at)}]]} 核对落脚再记录。`
      + `观察点 ${cellText(cue.observedFrom)}，来源和通行未核实，请保留原结构。`;
  }
}
