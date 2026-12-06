import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { canSeeEntity } from './terrain.ts';
import { canPoseOnGround } from './idle-actions.ts';
import { SkillBlocked, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import type { SkillCall } from './skills.ts';

type Gesture = Extract<SkillCall, { skill: 'gesture' }>;

async function holdGestureControl(bot: Bot, control: 'sneak' | 'jump', durationMs: number, ctx: SkillContext): Promise<void> {
  checkAbort(ctx);
  let owned = true;
  const release = () => {
    if (!owned) return;
    owned = false;
    bot.setControlState(control, false);
  };
  ctx.signal?.addEventListener('abort', release, { once: true });
  try {
    bot.setControlState(control, true);
    await sleep(durationMs);
    checkAbort(ctx);
  } finally {
    ctx.signal?.removeEventListener('abort', release);
    release();
  }
}

/** The action only uses packets that ordinary Java clients already render. */
export async function skillGesture(bot: Bot, call: Gesture, ctx: SkillContext): Promise<string> {
  checkAbort(ctx);
  if (ctx.bodyState?.().combatActive) throw new SkillBlocked('正在战斗，暂时不能做社交动作');
  if ((call.motion === 'wave' || call.motion === 'beckon') && bot.heldItem) {
    throw new SkillBlocked('挥手或招手前先把主手腾空，避免拿着工具或武器挥动');
  }
  if (call.motion === 'crouch_greeting' || call.motion === 'jump_cheer' || call.motion === 'spin') {
    if (!bot.entity.onGround) throw new SkillBlocked('不在地面上，不能做这个原地动作');
    if (!canPoseOnGround(bot, call.motion === 'jump_cheer')) {
      throw new SkillBlocked('脚下环境不稳、有流体或没有跳跃净空，暂不能做这个原地动作');
    }
  }

  let eyes: Vec3 | null = null;
  const targetLabel = call.name ? `面向 ${call.name} ` : '原地';
  if (call.name) {
    const player = bot.players[call.name];
    const target = player?.entity;
    if (!target || target.type !== 'player' || target.isValid === false) {
      throw new SkillBlocked(`当前看不到玩家 ${call.name}，不能对其做动作`);
    }
    const distance = bot.entity.position.distanceTo(target.position);
    if (distance > 6 || !canSeeEntity(bot, target)) {
      throw new SkillBlocked(`玩家 ${call.name} 不在 6 格内的视线中；先走近并确认没有墙遮挡`);
    }
    eyes = target.position.offset(0, Math.min(target.height ?? 1.8, 1.62), 0);
    await bot.lookAt(eyes);
    checkAbort(ctx);
  }

  if (call.motion === 'wave') {
    bot.swingArm('right');
    await sleep(420);
    checkAbort(ctx);
    bot.swingArm('right');
    return `${targetLabel}挥了两下手；没有攻击或发送聊天`;
  }
  if (call.motion === 'bow') {
    const wasSneaking = bot.getControlState('sneak');
    if (!wasSneaking) bot.setControlState('sneak', true);
    try {
      await sleep(460);
      checkAbort(ctx);
    } finally {
      if (!wasSneaking) bot.setControlState('sneak', false);
    }
    return `${targetLabel}短暂蹲下致意；没有发送聊天`;
  }
  if (call.motion === 'crouch_greeting') {
    if (bot.getControlState('sneak')) throw new SkillBlocked('正在潜行，先保持当前姿势');
    await holdGestureControl(bot, 'sneak', 180, ctx);
    await sleep(140);
    checkAbort(ctx);
    if (!canPoseOnGround(bot) || bot.getControlState('sneak')) {
      return `${targetLabel}轻蹲致意；现场变化后停下了`;
    }
    await holdGestureControl(bot, 'sneak', 180, ctx);
    return `${targetLabel}友好地连续轻蹲了两下；没有发送聊天`;
  }
  if (call.motion === 'jump_cheer') {
    if (bot.getControlState('jump')) throw new SkillBlocked('已有跳跃动作，先等当前动作结束');
    await holdGestureControl(bot, 'jump', 160, ctx);
    await sleep(480);
    checkAbort(ctx);
    if (!canPoseOnGround(bot, true) || bot.getControlState('jump')) {
      return `${targetLabel}轻跳欢呼；现场变化后停下了`;
    }
    await holdGestureControl(bot, 'jump', 160, ctx);
    return `${targetLabel}开心地轻跳了两下；没有移动走位或发送聊天`;
  }
  if (call.motion === 'spin') {
    const { yaw, pitch } = bot.entity;
    try {
      for (let i = 1; i <= 8; i++) {
        if (!canPoseOnGround(bot)) return `${targetLabel}转了半步；现场变化后停下了`;
        await bot.look(yaw + (i * Math.PI) / 4, pitch, true);
        await sleep(55);
        checkAbort(ctx);
      }
    } finally {
      if (!ctx.aborted()) await bot.look(yaw, pitch, true).catch(() => undefined);
    }
    return `${targetLabel}开心地转了一圈；没有移动或发送聊天`;
  }
  if (call.motion === 'beckon') {
    const wasSneaking = bot.getControlState('sneak');
    let crouched = false;
    bot.swingArm('right');
    try {
      await sleep(260);
      checkAbort(ctx);
      if (!wasSneaking) {
        bot.setControlState('sneak', true);
        crouched = true;
      }
      await sleep(220);
      checkAbort(ctx);
    } finally {
      if (crouched) bot.setControlState('sneak', false);
    }
    bot.swingArm('right');
    return `${targetLabel}招了招手并短暂蹲下；没有移动或发送聊天`;
  }
  if (call.motion === 'shake_head') {
    const { yaw, pitch } = bot.entity;
    try {
      await bot.look(yaw - 0.32, pitch, true);
      await sleep(170);
      checkAbort(ctx);
      await bot.look(yaw + 0.32, pitch, true);
      await sleep(170);
      checkAbort(ctx);
    } finally {
      await bot.look(yaw, pitch, true).catch(() => undefined);
    }
    return `${targetLabel}摇了摇头；没有发送聊天`;
  }
  if (eyes) {
    await bot.lookAt(new Vec3(eyes.x, eyes.y - 0.45, eyes.z));
    await sleep(180);
    checkAbort(ctx);
    await bot.lookAt(eyes);
  } else {
    const { yaw, pitch } = bot.entity;
    try {
      await bot.look(yaw, Math.max(-Math.PI / 2 + 0.05, pitch - 0.35), true);
      await sleep(180);
      checkAbort(ctx);
      await bot.look(yaw, pitch, true);
    } finally {
      await bot.look(yaw, pitch, true).catch(() => undefined);
    }
  }
  return `${targetLabel}点了点头；没有发送聊天`;
}
