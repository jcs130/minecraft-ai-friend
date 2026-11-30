import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
import { SkillBlocked } from './skill-context.ts';
import { bodyWaterObservation } from './water-observation.ts';

/** A loaded observation of immersion. Ground contact can coexist with shallow flowing water. */
export function wetContainerApproach(bot: Bot): Vec3 | null {
  const position = bot.entity?.position;
  if (!position || (bot as Bot & { vehicle?: unknown }).vehicle != null) return null;
  if (bodyWaterObservation(bot) !== true) return null;
  return position.clone();
}

export class ContainerWaterApproachBlocked extends SkillBlocked {
  constructor(cause: SkillBlocked, station?: string) {
    const blocked = station
      ? `接近${station}时仍在同一处水中，已停止尝试其他${station}。先用 surface 上岸并确认站稳，或找一处可直接使用的${station}。`
      : '接近容器时仍在同一处水中，已停止尝试其他容器。先用 surface 上岸并确认站稳，或找到可直接开窗的容器，再继续存取。';
    super(blocked + '原路线回执：' + cause.message,
      cause.scene, cause.source, cause.code, {
        ...cause.decision, reason: 'container-wet-approach', retryable: false,
        continue_when: '上岸并确认站稳，或确认有一个不用再寻路就能打开的容器',
      });
  }
}

/** Classify only approach failures. Opening, permission and slot errors keep their own cause. */
export async function approachContainer(bot: Bot, approach: () => Promise<void>, station?: string): Promise<void> {
  const from = wetContainerApproach(bot);
  try {
    await approach();
  } catch (error) {
    if (from && error instanceof SkillBlocked && error.source === 'local' && error.code !== 'navigation-location-changed') {
      const current = wetContainerApproach(bot);
      // One-block-scale movement counts as a new approach, not stationary drift at the start.
      if (current && current.distanceTo(from) < 1) throw new ContainerWaterApproachBlocked(error, station);
    }
    throw error;
  }
}
