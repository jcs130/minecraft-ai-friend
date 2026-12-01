import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type { PositionXYZ } from './blueprint.ts';
import type { BlueprintStep } from './blueprint-plan.ts';

const MAX_READ_CELLS = 2_048;
const MAX_RECENT_SITES = 12;
const RETRY_WINDOW_MS = 120_000;
const NEARBY_CELLS: readonly PositionXYZ[] = [
  [0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

export interface BlueprintRetryScene {
  scope?: string | null;
  key: string;
  versionId: string;
  anchor: PositionXYZ;
  limit: number;
  mode: string;
  steps: readonly Pick<BlueprintStep, 'index' | 'from' | 'to'>[];
  stock: Readonly<Record<string, number>>;
}

export interface BlueprintRetryEvidence {
  key: string;
  scene: string;
}

/** Remembers only a recent zero-progress failure in a fully observed, identical scene. */
export class BlueprintRetryBook {
  private readonly byBody = new WeakMap<Bot, Map<string, { scene: string; reason: string; expiresAt: number }>>();

  capture(bot: Bot, scene: BlueprintRetryScene): BlueprintRetryEvidence | null {
    const body = bot.entity?.position;
    if (!body || !scene.steps.length) return null;
    const [ox, oy, oz] = scene.anchor;
    const cells = new Set<string>();
    const states: number[] = [];
    for (const { from, to } of scene.steps) {
      for (let y = from[1]; y <= to[1]; y++) {
        for (let z = from[2]; z <= to[2]; z++) {
          for (let x = from[0]; x <= to[0]; x++) {
            for (const [dx, dy, dz] of NEARBY_CELLS) {
              const wx = ox + x + dx;
              const wy = oy + y + dy;
              const wz = oz + z + dz;
              const coord = `${wx},${wy},${wz}`;
              if (cells.has(coord)) continue;
              if (cells.size >= MAX_READ_CELLS) return null;
              const block = bot.blockAt(new Vec3(wx, wy, wz), false);
              if (!block || !Number.isInteger(block.stateId)) return null;
              cells.add(coord);
              states.push(block.stateId);
            }
          }
        }
      }
    }
    const bodyGrid = [body.x, body.y, body.z].map(Math.floor);
    const stock = Object.entries(scene.stock).filter(([, count]) => count > 0).sort(([a], [b]) => a.localeCompare(b));
    return {
      key: JSON.stringify([scene.scope, bot.game?.dimension, scene.key, scene.versionId, scene.anchor, scene.limit, scene.mode]),
      scene: JSON.stringify([bodyGrid, scene.steps.map(step => step.index), states, stock]),
    };
  }

  previous(bot: Bot, evidence: BlueprintRetryEvidence | null, now = Date.now()): string | null {
    if (!evidence) return null;
    const memo = this.byBody.get(bot)?.get(evidence.key);
    return memo && memo.expiresAt > now && memo.scene === evidence.scene ? memo.reason : null;
  }

  remember(bot: Bot, before: BlueprintRetryEvidence | null, after: BlueprintRetryEvidence | null,
    reason: string, now = Date.now()): void {
    if (!before || !after || before.key !== after.key || before.scene !== after.scene) return;
    const entries = this.byBody.get(bot) ?? new Map();
    entries.delete(before.key);
    entries.set(before.key, { scene: before.scene, reason, expiresAt: now + RETRY_WINDOW_MS });
    while (entries.size > MAX_RECENT_SITES) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    this.byBody.set(bot, entries);
  }
}
