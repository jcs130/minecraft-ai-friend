import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
import { SkillBlocked } from './skill-context.ts';
import { headWaterObservation, waterAtPoint } from './water-observation.ts';

/** A loaded observation of swimming/wading without confirmed footing. */
export function wetContainerApproach(bot: Bot): Vec3 | null {
  const position = bot.entity?.position;
  if (!position || bot.entity.onGround === true || (bot as Bot & { vehicle?: unknown }).vehicle != null) return null;
  if (waterAtPoint(bot, position) !== true && headWaterObservation(bot).wet !== true) return null;
  return position.clone();
}

export class ContainerWaterApproachBlocked extends SkillBlocked {
  constructor(cause: SkillBlocked) {
    super(`接近容器时仍在同一处水中，已停止尝试其他容器。先用 surface 上岸并确认站稳，或找到可直接开窗的容器，再继续存取。原路线回执：${cause.message}`,
      cause.scene, cause.source, cause.code, {
        ...cause.decision, reason: 'container-wet-approach', retryable: false,
        continue_when: '上岸并确认站稳，或确认有一个不用再寻路就能打开的容器',
      });
  }
}

/** Classify only approach failures. Opening, permission and slot errors keep their own cause. */
export async function approachContainer(bot: Bot, approach: () => Promise<void>): Promise<void> {
  const from = wetContainerApproach(bot);
  try {
    await approach();
  } catch (error) {
    if (from && error instanceof SkillBlocked && error.source === 'local' && error.code !== 'navigation-location-changed') {
      const current = wetContainerApproach(bot);
      // One-block-scale movement counts as a new approach, not stationary drift at the start.
      if (current && current.distanceTo(from) < 1) throw new ContainerWaterApproachBlocked(error);
    }
    throw error;
  }
}
