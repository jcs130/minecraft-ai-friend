import { onConnectionEnd } from './connection-end.ts';
/** Short input sequences share the executor's body ownership and report observed movement. */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { flightState, flyWithInput } from './flight.ts';
import { SkillBlocked, checkAbort, sleep, type BodyInputContext, type SkillContext } from './skill-context.ts';
import type { ControlKey, SkillCall } from './skills.ts';
import { bodyInWater } from './terrain.ts';
import { breathingReadout } from './breathing.ts';
import { swimWaterlineCell, waterAtPoint } from './water-observation.ts';
/** Self-local readings only. Unknown water/oxygen is never replaced with a healthy default. */
export function movementReadout(bot: Bot) {
  const breath = breathingReadout(bot, { attach: false });
  const feetWet = bot.entity?.position ? waterAtPoint(bot, bot.entity.position) : null;
  const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
  return { feetWet, headWet: breath.headWet, bodyWet: breath.bodyWet,
    oxygen: breath.oxygen,
    yaw: finite(bot.entity?.yaw), pitch: finite(bot.entity?.pitch),
    onGround: typeof bot.entity?.onGround === 'boolean' ? bot.entity.onGround : null,
    elytraFlying:typeof (bot.entity as typeof bot.entity & {elytraFlying?:boolean})?.elytraFlying==='boolean'
      ?(bot.entity as typeof bot.entity & {elytraFlying?:boolean}).elytraFlying:null,
    vehicleAttached: (bot as Bot & { vehicle?: unknown }).vehicle != null };
}

interface InputLease {
  keys: ControlKey[];
  mode: Extract<SkillCall, { skill: 'control' }>['mode'];
  finish: () => void;
  reason?: string;
  source?: 'server' | 'local';
}
const inputs = new WeakMap<Bot, InputLease>();
const nativeInputs = new WeakMap<Bot, Set<symbol>>();

/** A native program owns its key state until completion or revocation. */
export function ownNativeControlInput(bot: Bot): () => void {
  const owners = nativeInputs.get(bot) ?? new Set<symbol>();
  const owner = Symbol('native control');
  owners.add(owner); nativeInputs.set(bot, owners);
  return () => {
    owners.delete(owner);
    if (!owners.size && nativeInputs.get(bot) === owners) nativeInputs.delete(bot);
  };
}

/** Passive treading must not rewrite an explicit water skill or native key program. */
export function waterControlActive(bot: Bot): boolean {
  return inputs.get(bot)?.mode === 'water' || (nativeInputs.get(bot)?.size ?? 0) > 0;
}

/** Release before another owner presses keys; a late continuation cannot release that owner's input. */
export function cancelControlInput(bot: Bot, reason: string, source: 'server' | 'local' = 'local'): void {
  const lease = inputs.get(bot);
  if (!lease) return;
  lease.finish();
  inputs.delete(bot);
  lease.reason = reason;
  lease.source = source;
  for (const key of lease.keys) bot.setControlState(key, false);
}

/** A measured breathing surface is a possible short meal boundary, not a ground waypoint. */
export function surfacePauseReady(bot: Bot): boolean {
  const state=movementReadout(bot);
  return bot.physicsEnabled===true&&!flightState(bot).flying&&!state.vehicleAttached
    &&state.bodyWet===true&&state.headWet===false&&state.oxygen!==null&&state.oxygen>=10
    &&Number.isFinite(bot.entity?.velocity?.y)&&Math.abs(bot.entity.velocity.y)<0.25;
}

/** Hold buoyancy only for this owned, bounded pause; cancellation cannot clear a successor's keys. */
export async function surfacePause<T>(bot:Bot,ctx:SkillContext,run:(check:()=>void)=>Promise<T>):Promise<T>{
  if(!surfacePauseReady(bot))return run(()=>checkAbort(ctx));
  if(inputs.has(bot))throw new SkillBlocked('上一段直接控制尚未交还身体');
  checkAbort(ctx);
  const lease:InputLease={keys:['jump'],mode:'water',finish:()=>{}};
  inputs.set(bot,lease);
  const release=ownNativeControlInput(bot),deadline=Date.now()+20_000;
  const cancel=(reason:string,source:'local'|'server'='local')=>{if(inputs.get(bot)===lease)cancelControlInput(bot,reason,source);};
  const check=()=>{checkAbort(ctx);if(lease.reason)throw new SkillBlocked(lease.reason,[],lease.source,'execution-context-changed');};
  const tick=()=>{
    if(inputs.get(bot)!==lease)return;
    if(ctx.aborted()||Date.now()>=deadline){cancel('水面短暂停留已取消或超时');return;}
    if((bot as Bot & {vehicle?:unknown}).vehicle||!bot.physicsEnabled){cancel('身体控制条件已变化');return;}
    bot.setControlState('jump',bodyInWater(bot));
  };
  const death=()=>cancel('玩家已死亡','server'),respawn=()=>cancel('出生位置或维度已变化','server'),forced=()=>cancel('服务端修正了位置','server');
  const detach=onConnectionEnd(bot,()=>cancel('Minecraft连接已结束','server'));
  bot.on('physicsTick',tick);bot.on('death',death);bot.on('respawn',respawn);bot.on('forcedMove',forced);
  try{tick();const result=await run(check);check();return result;}
  finally{cancel('水面短暂停留结束');release();detach();bot.off('physicsTick',tick);bot.off('death',death);bot.off('respawn',respawn);bot.off('forcedMove',forced);}
}

/** One ground controller shares input revocation with ordinary direct control. */
export async function groundInputSequence<T>(bot:Bot,ctx:SkillContext,
 run:(input:{check():void;keys(keys:ControlKey[]):void;brake():void})=>Promise<T>):Promise<T>{
  checkAbort(ctx);
  if(inputs.has(bot))throw new SkillBlocked('上一段直接控制尚未交还身体');
  if(!bot.physicsEnabled||flightState(bot).flying||bodyInWater(bot)||(bot as Bot & {vehicle?:unknown}).vehicle)
    throw new SkillBlocked('精确地面路线需要未乘坐、未飞行的地面身体；水路或载具用对应能力');
  const lease:InputLease={keys:['forward','back','left','right','jump','sneak','sprint'],mode:'ground',finish:()=>{}};
  inputs.set(bot,lease);
  const release=ownNativeControlInput(bot);
  const cancel=(reason:string,source:'local'|'server'='local')=>{if(inputs.get(bot)===lease)cancelControlInput(bot,reason,source);};
  const check=()=>{if(lease.reason)throw new SkillBlocked(lease.reason,[],lease.source,'navigation-location-changed');checkAbort(ctx);};
  const keys=(pressed:ControlKey[])=>{check();for(const key of lease.keys)bot.setControlState(key,pressed.includes(key));};
  const death=()=>cancel('玩家已死亡','server'),respawn=()=>cancel('出生位置或维度已变化','server'),forced=()=>cancel('服务端修正了位置；重新观察后再选择路线','server');
  const detach=onConnectionEnd(bot,()=>cancel('Minecraft连接已结束','server'));
  bot.on('death',death);bot.on('respawn',respawn);bot.on('forcedMove',forced);
  // Physics may catch up several frames in one event-loop turn. This
  // callback can only release an input owned by this exact live lease.
  const brake=()=>{
    if (inputs.get(bot)===lease && !lease.reason) bot.setControlState('forward',false);
  };
  try{keys([]);return await run({check,keys,brake});}
  finally{cancel('精确路线控制结束');release();detach();bot.off('death',death);bot.off('respawn',respawn);bot.off('forcedMove',forced);}
}

export async function skillControl(bot: Bot, call: Extract<SkillCall, { skill: 'control' }>, ctx: BodyInputContext,
  options: { finishAtBank?: boolean; allowWaterline?: boolean } = {}): Promise<string> {
  checkAbort(ctx);
  if (!bot.entity?.position) throw new SkillBlocked('还没进入世界，不能直接控制');
  if (inputs.has(bot)) throw new SkillBlocked('上一段直接控制尚未交还身体');
  if (call.mode !== 'flight' && (!bot.physicsEnabled || flightState(bot).flying)) {
    throw new SkillBlocked('当前飞行尚未结束；继续空中移动用 mode:flight，地面控制前先 land');
  }
  const leavingBank = (): boolean => options.finishAtBank === true && !bot.entity.onGround;
  const stillInWater = (): boolean => bodyInWater(bot) || options.allowWaterline === true && swimWaterlineCell(bot) !== null;
  if (call.mode === 'water' && ((!stillInWater() && !leavingBank()) || (bot as Bot & { vehicle?: unknown }).vehicle != null)) {
    throw new SkillBlocked('water 控制要求身体已在水中且未乘坐载具；先核对现场');
  }
  const start = bot.entity.position.clone();
  const startedAt = Date.now();
  const waterStart = call.mode === 'water' ? breathingReadout(bot) : null;
  let waterEnd = waterStart;
  let maxDistance = 0;
  let stoppedAt: number | undefined;
  let last = { position: start, onGround: bot.entity.onGround, flying: flightState(bot).flying,
    yaw: bot.entity.yaw, pitch: bot.entity.pitch, at: startedAt };
  const sample = (): void => {
    if (stoppedAt !== undefined || !bot.entity?.position) return;
    last = { position: bot.entity.position.clone(), onGround: bot.entity.onGround, flying: flightState(bot).flying,
      yaw: bot.entity.yaw, pitch: bot.entity.pitch, at: Date.now() };
    if (waterStart) waterEnd = breathingReadout(bot, {attach:false});
    maxDistance = Math.max(maxDistance, last.position.distanceTo(start));
  };
  const lease: InputLease = { keys: [], mode: call.mode, finish: () => { sample(); stoppedAt = Date.now(); } };
  inputs.set(bot, lease);
  const cancel = (reason: string, source: 'server' | 'local' = 'local'): void => {
    if (inputs.get(bot) === lease) cancelControlInput(bot, reason, source);
  };
  const onEnd = (): void => cancel('Minecraft 连接已结束', 'server');
  const onDeath = (): void => cancel('玩家已死亡', 'server');
  const onRespawn = (): void => cancel('维度或出生位置已变化', 'server');
  const onForcedMove = (): void => cancel('服务端修正了位置；重新观察后再控制', 'server');
  const detachEnd = onConnectionEnd(bot, onEnd);
  bot.on('death', onDeath);
  bot.on('respawn', onRespawn);
  bot.on('forcedMove', onForcedMove);
  const interrupted = (): boolean => !!lease.reason || ctx.aborted();
  const assertActive = (): void => {
    if (lease.reason) throw new SkillBlocked(lease.reason, [], lease.source);
    checkAbort(ctx);
    if (call.mode === 'water') {
      if (!stillInWater() && !options.finishAtBank) {
        throw new SkillBlocked(bot.entity.onGround === true
          ? '已离开水体，停止水中输入；重新观察'
          : '已松开水中输入，脚下还未站稳，暂不能判定已上岸', [], 'local', 'control-left-water');
      }
      if ((bot as Bot & { vehicle?: unknown }).vehicle != null) throw new SkillBlocked('载具状态已改变，停止水中输入');
    }
  };
  const observed = (): string => {
    sample();
    const end = last.position;
    const xyz = (p: Vec3): string => `(${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)})`;
    const damage = waterStart && waterEnd && waterStart.observationId === waterEnd.observationId
      && waterStart.observationEpoch === waterEnd.observationEpoch
      && waterStart.entityId === waterEnd.entityId && waterStart.dimension === waterEnd.dimension
      && waterStart.healthLoss !== null && waterEnd.healthLoss !== null && waterEnd.healthLoss >= waterStart.healthLoss
      ? waterEnd.healthLoss - waterStart.healthLoss : '未知';
    return `实际起点${xyz(start)}→终点${xyz(end)}；位移${xyz(end.minus(start))}，最远偏移${maxDistance.toFixed(2)}格；`
      + `耗时${(stoppedAt ?? Date.now()) - startedAt}毫秒；观测于${new Date(last.at).toISOString()}；onGround:${last.onGround}，flying:${last.flying}；`
      + `当前朝向 yaw:${(last.yaw * 180 / Math.PI).toFixed(1)}° pitch:${(last.pitch * 180 / Math.PI).toFixed(1)}°`
      + (waterStart && waterEnd ? `；头部浸水:${waterStart.headWet ?? '未知'}→${waterEnd.headWet ?? '未知'}；氧气:${waterStart.oxygen ?? '未知'}→${waterEnd.oxygen ?? '未知'}/20`
        + `；生命:${waterStart.health ?? '未知'}→${waterEnd.health ?? '未知'}；期间收到伤害:${damage}`
        + `；氧气更新时间:${waterEnd.oxygenUpdatedAt ?? '未知'}` : '');
  };
  try {
    if (call.yawDeg !== undefined || call.pitchDeg !== undefined) {
      const angle=(current:number,degrees:number|undefined)=>degrees===undefined?current
        :(call.orientation==='absolute'?0:current)+degrees*Math.PI/180;
      const yaw = angle(bot.entity.yaw,call.yawDeg);
      const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, angle(bot.entity.pitch,call.pitchDeg)));
      await bot.look(yaw, pitch, true);
    }
    assertActive();
    if (call.mode === 'flight') {
      await flyWithInput(bot, call.durationMs, interrupted, sample, () => {
        assertActive();
        lease.keys = call.keys;
        for (const key of lease.keys) bot.setControlState(key, true);
        return () => {
          if (inputs.get(bot) !== lease) return;
          for (const key of lease.keys) bot.setControlState(key, false);
          lease.keys = [];
        };
      });
    } else {
      // The previous passive tread may still hold jump even with no path active.
      // Include it in this lease so all exits release it without touching a new owner.
      if (call.mode === 'water') bot.setControlState('jump', false);
      lease.keys = call.mode === 'water' ? [...new Set<ControlKey>([...call.keys, 'jump'])] : call.keys;
      for (const key of call.keys) bot.setControlState(key, true);
      const until = Date.now() + call.durationMs;
      while (Date.now() < until) {
        assertActive();
        if (options.finishAtBank && !bodyInWater(bot) && bot.entity.onGround) break;
        await sleep(Math.min(50, until - Date.now()));
        sample();
      }
    }
    assertActive();
    sample();
    const pressed = new Set(call.keys);
    const vertical = call.mode === 'flight' ? pressed.has('jump') !== pressed.has('sneak') : pressed.has('jump');
    const translation = pressed.has('forward') !== pressed.has('back')
      || pressed.has('left') !== pressed.has('right') || vertical;
    if (translation && call.durationMs >= 250 && maxDistance <= .05) {
      throw new SkillBlocked('移动输入已执行，但本次最大位移不足 0.05 格；未确认移动，碰撞、地形或服务端控制原因尚未核实',
        [], 'local', 'control-no-progress');
    }
    return `直接控制结束（${call.mode}，${call.keys.join('+') || (call.mode === 'water' ? '松键自然下沉' : '仅转头')}；客户端观测）；${observed()}；按键已释放，到达目标须按现场或 expect 另行核验`;
  } catch (error) {
    if (error instanceof SkillBlocked) {
      throw new SkillBlocked(lease.reason ?? error.message, [...error.scene, observed()], lease.source ?? error.source, error.code, error.decision);
    }
    throw error;
  } finally {
    ctx.diag?.write({ lane: 'body', event: 'control-ended', taskId: ctx.taskId,
      msg: observed(), data: { call, interruptedBy: lease.reason ?? ctx.abortedBy?.() ?? null,
        ...(waterStart ? {waterReadings:{start:waterStart,end:waterEnd}} : {}) } });
    cancel('直接控制结束');
    detachEnd();
    bot.off('death', onDeath);
    bot.off('respawn', onRespawn);
    bot.off('forcedMove', onForcedMove);
  }
}

/** Small lateral correction owned by emergency ascent. No yaw control, no
 * second pathfinder goal. Release only our own directions, never jump. */
export function nudgeWaterCenter(bot: Bot, dx: number, dz: number): (() => void) | null {
  if (inputs.has(bot) || waterControlActive(bot) || bot.physicsEnabled !== true ||
      bot.pathfinder?.goal || !Number.isFinite(bot.entity.yaw) ||
      !Number.isFinite(dx) || !Number.isFinite(dz) || !Math.hypot(dx,dz)) return null;
  const sin = Math.sin(bot.entity.yaw), cos = Math.cos(bot.entity.yaw);
  const threshold = Math.hypot(dx,dz) * Math.sin(Math.PI/8);
  const f = -dx*sin - dz*cos, l = -dx*cos + dz*sin;
  const keys: ControlKey[] = [];
  if (Math.abs(f) >= threshold) keys.push(f > 0 ? 'forward' : 'back');
  if (Math.abs(l) >= threshold) keys.push(l > 0 ? 'left' : 'right');
  const start=bot.entity.position.clone();
  const release = () => {
    if (inputs.get(bot) === lease) cancelControlInput(bot,'上浮侧移结束');
  };
  const tick = () => {
    const p=bot.entity?.position;
    if (!p || p.y-start.y>.09 || Math.hypot(p.x-start.x,p.z-start.z)>=.18 || bot.pathfinder?.goal) release();
  };
  const timer = setTimeout(release,180);
  const detach = onConnectionEnd(bot,release);
  const lease: InputLease = {keys,mode:'water',finish() {
    clearTimeout(timer);
    detach();
    bot.off('physicsTick',tick);
    bot.off('death',release);
    bot.off('respawn',release);
    bot.off('forcedMove',release);
  }};
  inputs.set(bot,lease);
  bot.on('physicsTick',tick);
  bot.on('death',release);
  bot.on('respawn',release);
  bot.on('forcedMove',release);
  for (const key of keys) bot.setControlState(key,true);
  return release;
}
