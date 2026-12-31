/**
 * Join an authenticated final delivery to one revision of an inventory-only
 * preparation plan. Callers verify the owner, session, real world, amount,
 * final status and the intent of each step. This filter cannot certify or
 * update any step, undo a pause, refund supplies or grant a reward.
 */
export type DeliveredInventory = Readonly<{
  scope: string; at: number; item: string; quantity: number;
  committed: true; complete: true;
}>;
type Checkpoint = Readonly<{ state: string; verify?: readonly unknown[] | null; judgment?: string | null }>;
type Preparation = Readonly<{
  at: number; revisionStartedAt?: number; evidenceScope?: string;
  status?: string; progress?: unknown; recheckHold?: boolean;
  delivery?: unknown; blueprint?: string|null; projectId?: string|null; siteId?: string|null;
  structureId?: string|null; signAnchor?:unknown;
  plan: { steps:readonly Checkpoint[] };
}>;
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;

/** Return the original candidate without mutating it, never a completion receipt.
 * A spent item may satisfy a prior preparation dependency, never unrelated
 * stock, a promise to a player, a physical project or a new revision. */
export function consumedPreparation<T extends Preparation>(goals:readonly T[],proof:DeliveredInventory,
  describesOnlyDelivery:(goal:T)=>boolean):T|undefined {
  if(proof.committed!==true||proof.complete!==true||typeof proof.scope!=='string'||!proof.scope.trim()||
      !positive(proof.at)||!positive(proof.quantity)||typeof proof.item!=='string'||!/^[a-z0-9_]+$/u.test(proof.item))return;
  const matches=goals.filter(g=>g.evidenceScope===proof.scope);
  const g=matches[0];
  if(matches.length!==1||!g||g.status!==undefined&&g.status!=='active'&&g.status!=='blocked'||
      !positive(g.at)||g.at>proof.at||g.revisionStartedAt!==undefined&&
        (!positive(g.revisionStartedAt)||g.revisionStartedAt>proof.at||g.revisionStartedAt<g.at)||
      g.progress||g.delivery||g.blueprint||g.projectId||g.siteId||g.structureId||g.signAnchor||g.recheckHold)return;
  const steps=g.plan.steps, last=steps.at(-1);
  if(steps.length<2||!last?.judgment?.trim()||last.verify?.length||last.state!=='pending')return;
  let allocated=0;
  for(const s of steps.slice(0,-1)){
    if(s.state!=='pending'&&s.state!=='verified'||s.judgment||s.verify?.length!==1)return;
    const p=s.verify[0] as {source?:unknown; item?:unknown; count?:{op?:unknown;n?:unknown}}|null;
    if(!p||p.source!=='inventory'||p.item!==proof.item||p.count?.op!=='>='||
        !positive(p.count.n)||p.count.n>proof.quantity-allocated)return;
    allocated+=p.count.n;
  }
  return describesOnlyDelivery(g) ? g : undefined;
}
