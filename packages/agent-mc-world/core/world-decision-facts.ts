import type { Bot } from 'mineflayer';
import { liveHealthLimit } from './health-sources.ts';
import type { WorldRequestFacts } from '../src/contracts/host.ts';
import { normalizeDimension } from './escape.ts';
import type { QueueStatus } from './executor.ts';
import { identityObservations } from './identity-observation.ts';
import { journeyChoicePolicy, type JourneyChoicePolicy, type JourneyOpportunity } from './journey.ts';
import type { movementReadout } from './skills-control.ts';
import type { WorldSnapshot } from './terrain.ts';
import { goalOwnerKind } from './travel.ts';

interface WorldDecisionFactInputs {
  snap: WorldSnapshot;
  bot: Bot | null;
  threats: WorldSnapshot['entities'];
  running: QueueStatus['running'] | undefined;
  queue: QueueStatus | undefined;
  last: { kind: string; at: number; text: string } | null;
  journey: JourneyOpportunity | null;
  movement: ReturnType<typeof movementReadout> | null;
  connectionReadiness(): { ready: boolean; phase: string };
  realmKey(): string;
  restriction: string | null;
  fighting: boolean;
  environment: string | null;
  fleeHealth: number;
  connectionGeneration: number;
  routePositionEpoch: number;
  journeyPolicy?: Partial<JourneyChoicePolicy>;
}

/** Project current evidence for fast classification and route stability consumers. */
export function projectWorldDecisionFacts({ snap, bot, threats, running, queue, last, journey, movement,
  connectionReadiness, realmKey, restriction, fighting, environment, fleeHealth,
  connectionGeneration, routePositionEpoch, journeyPolicy,
}: WorldDecisionFactInputs): Required<Pick<WorldRequestFacts, 'decision' | 'decisionStability'>> {
  // Coordinates belong to a level. The dimension type still drives physics.
  const dimension = normalizeDimension(snap.world?.key ?? snap.dimension);
  const sampledAtMs = Date.now();
  const connection = connectionReadiness();
  const maxHealth = connection.ready ? liveHealthLimit(bot, snap.health, snap.maxHealth, sampledAtMs) : null;
  return {
    decision: { sampledAtMs, state: {
      identityObservations: identityObservations(snap, sampledAtMs),
      connection, dimension,
      position: [snap.position.x, snap.position.y, snap.position.z].map(value => Math.round(value * 10) / 10),
      health: snap.health, maxHealth, food: snap.food, air: snap.inWater ? snap.oxygen : null, motion: snap.motion,
      danger: { water: snap.inWater, environment,
        hostileCount: threats.length, nearestHostile: threats.length ? Math.min(...threats.map(entity => entity.distance)) : null,
        unreportedEntities: snap.entitiesOmitted, effects: snap.effects.map(effect => [effect.name, effect.level]) },
      action: { fighting,
        task: queue?.running ? { id: queue.running.id, step: queue.running.step,
          index: queue.running.stepIndex, total: queue.running.stepCount, elapsedMs: queue.running.elapsedMs } : null,
        queued: queue?.waiting.length ?? 0 },
      constraints: { body: restriction, support: snap.standingOn, supportSource: 'world.footing.block', grounded: snap.onGround },
      lastTask: last ? { kind: last.kind, at: last.at, text: last.text.length <= 160 ? last.text
        : last.text.slice(0, 50) + '…[abridged]…' + last.text.slice(-100) } : null,
    } },
    decisionStability: { sampledAtMs,
      identity: [realmKey(), bot?.player?.uuid ?? bot?.username ?? null], dimension,
      position: [snap.position.x, snap.position.y, snap.position.z], health: snap.health, maxHealth, food: snap.food,
      guards: { body: [snap.inWater, snap.inWater ? snap.oxygen : null],
        place: [snap.biome, snap.standingOn, snap.dimension, snap.gameMode],
        clock: [snap.timeOfDay >= 13000 && snap.timeOfDay < 23000, snap.raining, snap.light === null ? null : snap.light <= 7] },
      route: { generation: connectionGeneration, positionEpoch: routePositionEpoch, speedBlocksPerSec: snap.speed,
        ...(snap.world && { worldRevision: snap.world.revision }),
        policy: journeyChoicePolicy(journeyPolicy),
        risks: [
          ...(threats.some(e => e.visible) ? ['visible-hostile-species-not-attack-intent'] : []),
          ...(threats.some(e => !e.visible) ? ['nearby-occluded-hostile-species-not-attack-intent'] : []),
          ...(snap.health !== null && snap.health <= fleeHealth ? ['low-health'] : []),
          ...snap.effects.filter(effect => ['poison','wither'].includes(effect.name)).map(effect => `effect:${effect.name}`),
        ],
        task: running?.travel ? { id: running.id, stepIndex: running.stepIndex, stepCount: running.stepCount,
          step: running.step, skill: running.skill ?? '', resumable: running.resumable === true,
          destination: [...running.travel.destination], dimension: running.travel.dimension } : null,
        waiting: queue?.waiting.map(task => ({ id: task.id, label: task.label })) ?? [], hold: queue?.hold ?? null,
        goalOwner: bot ? goalOwnerKind(bot) : null, fighting,
        environment, windowOpen: !!bot?.currentWindow,
        cursorOccupied: !!bot?.inventory?.selectedItem,
        footing: snap.footing ? { kind: snap.footing.kind, block: snap.footing.block, grounded: snap.footing.grounded } : null,
        entities: snap.entities.map(reading => {
          const entity = reading.entityId === undefined ? undefined : bot?.entities[reading.entityId];
          const position = entity?.position;
          const health = (entity as {health?:unknown}|undefined)?.health;
          return { id:reading.entityId??null,name:reading.name,kind:reading.kind,visible:reading.visible??null,
            position:position?[position.x,position.y,position.z] as [number,number,number]:null,
            health:typeof health==='number'&&Number.isFinite(health)?health:null,note:reading.note??null,item:reading.item??null };
        }).sort((a,b)=>(a.id??-1)-(b.id??-1)),
        journeyId: journey?.id ?? null,
        journeyReason: journey?.reason ?? null,
        surfaceWater: movement?.bodyWet===true&&movement.headWet===false&&!movement.vehicleAttached,
        journeyCues: journey?.observations.map(cue => ({ position: [...cue.position] as [number,number,number], observedAtMs: cue.observedAtMs })) ?? [] } },
  };
}
