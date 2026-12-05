/**
 * 局部静态地图关键帧管理器（自动驾驶 Submap / 机器人 SLAM Keyframe 思路）。
 *
 * 地形、海岸、山谷、建筑本质上是静态/低频变化的局部地图：
 * - 仍在上一张局部地图覆盖半径内且地形无显著改动时，直接复用旧图并只汇报相对位姿偏移（0 截图、0 视觉 token）；
 * - 只有位移越界、垂直跨层、切维度、发生显著挖/建改动、超期或显式 force 时，才触发一次单张复合关键帧图刷新。
 */

export interface SubmapKeyframePolicy {
  /** 俯视静态地图默认覆盖边长（格），半径为 span / 2。 */
  span: number;
  /** 相对图心水平位移达到该格数时触发新关键帧。 */
  retriggerHorizontalBlocks: number;
  /** 相对图心垂直位移达到该格数（进洞/登高）时触发新关键帧。 */
  retriggerVerticalBlocks: number;
  /** 同一局部图内累计显著地形改动达到此次数时触发新关键帧。 */
  retriggerTerrainEdits: number;
  /** 同一关键帧最长复用时间（毫秒）。 */
  maxAgeMs: number;
}

export const DEFAULT_SUBMAP_POLICY: Readonly<SubmapKeyframePolicy> = {
  span: 64,
  retriggerHorizontalBlocks: 24,
  retriggerVerticalBlocks: 10,
  retriggerTerrainEdits: 6,
  maxAgeMs: 300_000,
};

export interface SubmapKeyframe {
  id: string;
  scope: string;
  generation: string;
  dimension: string;
  capturedAtMs: number;
  capturedAt: string;
  center: [number, number, number];
  span: number;
  terrainEditsAtCapture: number;
}

export type SubmapRefreshReason =
  | 'none'
  | 'forced'
  | 'scope-changed'
  | 'horizontal-drift'
  | 'vertical-shift'
  | 'terrain-edited'
  | 'expired';

export type SubmapEvaluation =
  | {
      shouldCapture: true;
      reason: SubmapRefreshReason;
      previous?: SubmapKeyframe;
      horizontalDist?: number;
      verticalDist?: number;
      terrainEditDelta?: number;
    }
  | {
      shouldCapture: false;
      reason: 'valid';
      keyframe: SubmapKeyframe;
      dx: number;
      dy: number;
      dz: number;
      horizontalDist: number;
      verticalDist: number;
      edgeMarginBlocks: number;
      ageSec: number;
    };

export interface SubmapQueryState {
  scope: string;
  generation: string;
  dimension: string;
  position: [number, number, number];
  nowMs?: number;
  force?: boolean;
}

export class SubmapKeyframeManager {
  private current: SubmapKeyframe | null = null;
  private terrainEdits = 0;
  private serial = 0;
  readonly policy: SubmapKeyframePolicy;

  constructor(policy: Partial<SubmapKeyframePolicy> = {}) {
    this.policy = { ...DEFAULT_SUBMAP_POLICY, ...policy };
  }

  recordTerrainEdit(count = 1): void {
    if (Number.isFinite(count) && count > 0) this.terrainEdits += Math.round(count);
  }

  invalidate(): void {
    this.current = null;
  }

  evaluate(state: SubmapQueryState): SubmapEvaluation {
    const nowMs = state.nowMs ?? Date.now();
    const prev = this.current;
    if (!prev) return { shouldCapture: true, reason: 'none' };
    if (state.force) return { shouldCapture: true, reason: 'forced', previous: prev };
    if (prev.scope !== state.scope || prev.generation !== state.generation || prev.dimension !== state.dimension) {
      return { shouldCapture: true, reason: 'scope-changed', previous: prev };
    }
    const dx = state.position[0] - prev.center[0];
    const dy = state.position[1] - prev.center[1];
    const dz = state.position[2] - prev.center[2];
    const horizontalDist = Math.hypot(dx, dz);
    const verticalDist = Math.abs(dy);
    const terrainEditDelta = Math.max(0, this.terrainEdits - prev.terrainEditsAtCapture);
    const ageMs = nowMs - prev.capturedAtMs;

    if (horizontalDist >= this.policy.retriggerHorizontalBlocks) {
      return { shouldCapture: true, reason: 'horizontal-drift', previous: prev, horizontalDist, verticalDist };
    }
    if (verticalDist >= this.policy.retriggerVerticalBlocks) {
      return { shouldCapture: true, reason: 'vertical-shift', previous: prev, horizontalDist, verticalDist };
    }
    if (terrainEditDelta >= this.policy.retriggerTerrainEdits) {
      return { shouldCapture: true, reason: 'terrain-edited', previous: prev, horizontalDist, verticalDist, terrainEditDelta };
    }
    if (ageMs < 0 || ageMs >= this.policy.maxAgeMs) {
      return { shouldCapture: true, reason: 'expired', previous: prev, horizontalDist, verticalDist };
    }

    const halfSpan = prev.span / 2;
    const edgeMarginBlocks = Math.max(0, halfSpan - Math.max(Math.abs(dx), Math.abs(dz)));
    return {
      shouldCapture: false,
      reason: 'valid',
      keyframe: prev,
      dx,
      dy,
      dz,
      horizontalDist,
      verticalDist,
      edgeMarginBlocks,
      ageSec: Math.max(0, Math.round(ageMs / 1000)),
    };
  }

  active(state: Omit<SubmapQueryState, 'force'>): Extract<SubmapEvaluation, { shouldCapture: false }> | null {
    const res = this.evaluate({ ...state, force: false });
    return res.shouldCapture ? null : res;
  }

  commit(input: {
    scope: string;
    generation: string;
    dimension: string;
    position: [number, number, number];
    capturedAt?: string;
    nowMs?: number;
    span?: number;
  }): SubmapKeyframe {
    const nowMs = input.nowMs ?? Date.now();
    const kf: SubmapKeyframe = {
      id: `submap#${++this.serial}`,
      scope: input.scope,
      generation: input.generation,
      dimension: input.dimension,
      capturedAtMs: nowMs,
      capturedAt: input.capturedAt ?? new Date(nowMs).toISOString(),
      center: [input.position[0], input.position[1], input.position[2]],
      span: input.span ?? this.policy.span,
      terrainEditsAtCapture: this.terrainEdits,
    };
    this.current = kf;
    return kf;
  }
}

export function renderSubmapReuseNotice(
  evalResult: Extract<SubmapEvaluation, { shouldCapture: false }>,
  dynamic: { position: [number, number, number]; medium?: string; health?: number | null; food?: number | null },
  thresholdBlocks = DEFAULT_SUBMAP_POLICY.retriggerHorizontalBlocks,
): string {
  const r = (n: number) => Math.round(n);
  const signed = (n: number) => `${n >= 0 ? '+' : ''}${Math.round(n)}`;
  const kf = evalResult.keyframe;
  const ego = [
    dynamic.medium || '',
    dynamic.health != null ? `HP ${Math.round(dynamic.health)}/20` : '',
    dynamic.food != null ? `饱食 ${Math.round(dynamic.food)}/20` : '',
  ].filter(Boolean).join('，');
  const num = kf.id.replace(/^submap#/, '#');
  return `[周围环视印象复用 ${num}｜仍在同一片区域，未重看] 当前 (${dynamic.position.map(r).join(', ')})，`
    + `相对刚才环视处 (${kf.center.map(r).join(', ')}) 偏移 (${signed(evalResult.dx)}, ${signed(evalResult.dy)}, ${signed(evalResult.dz)})`
    + `（水平 ${evalResult.horizontalDist.toFixed(1)} 格 < ${thresholdBlocks} 格，距边缘约 ${evalResult.edgeMarginBlocks.toFixed(1)} 格，已过 ${evalResult.ageSec}s`
    + `${ego ? `；${ego}` : ''}）。直接结合刚才对周围的印象行动即可，无需反复扫描；对外说话时只当自己记着周围地形，勿提“地图复用/关键帧”等系统词；确需重看传 force_image:true。`;
}
