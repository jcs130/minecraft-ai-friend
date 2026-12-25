/**
 * Remaining distance is a progress signal, never a path or arrival proof.
 * A column goal leaves elevation open. A precise height only contributes
 * when this body actually reported it. Never compare unlike metrics.
 */
export function remainingTravelDistance(target:readonly number[],x:number,y:unknown,z:number) {
  if ((target.length!==2&&target.length!==3)||!target.every(Number.isFinite)
      ||!Number.isFinite(x)||!Number.isFinite(z)) return;
  const dx=x-target[0]!, dz=z-target[target.length-1]!;
  if (target.length===3 && y!==undefined) {
    if (typeof y!=='number'||!Number.isFinite(y)) return;
    return {metric:'xyz',distance:Math.hypot(dx,y-target[1]!,dz)} as const;
  }
  return {metric:'xz',distance:Math.hypot(dx,dz)} as const;
}
