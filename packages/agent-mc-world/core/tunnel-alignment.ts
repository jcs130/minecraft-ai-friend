import type { Cell } from './geometry.ts';

/** Shared preview/execution diagnosis; never moves or changes the requested endpoint. */
export function spiralAlignmentError(start: Cell, target: Cell, projected = false): string | null {
  const run = Math.max(Math.abs(target.x - start.x), Math.abs(target.z - start.z));
  if (run === 0) return null;
  return `spiral 是垂直升降用的螺旋楼梯；${projected ? '预计起点' : '当前'}脚格 `
    + `(${start.x}, ${start.y}, ${start.z})，目标 (${target.x}, ${target.y}, ${target.z})，横向差 ${run} 格。`
    + 'at 的 X/Z 要与起点一致；若要从实际落脚格另起一段，'
    + `可用 at:["~",${target.y},"~"] 保留目标高度，不用先原地 goto。要对齐原计划起点时用 goto exact:true；斜通道不带 spiral。`;
}
