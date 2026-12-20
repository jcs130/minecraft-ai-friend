/** Host supplies a stable destination key and a scope including connection,
 * account and actual world. Only server-confirmed arrivals enter the window.
 * Repeated checks are side-effect free; no cooldown extension on rejection.
 */
export class ConfirmedTravelCycle {
  private scope = '';
  private visits: {key:string; at:number}[] = [];
  clear(): void { this.scope = ''; this.visits = []; }

  arrived(scope:string, key:string, now=Date.now()):void {
    if (!scope || !key || !Number.isFinite(now)) return;
    if (this.scope !== scope) { this.clear(); this.scope=scope; }
    const last=this.visits.at(-1);
    if (last && (now < last.at || last.key === key)) return;
    this.visits.push({key,at:now});
    if (this.visits.length > 3) this.visits.shift();
  }

  /** Permit a round trip; prevent a second immediate shuttle back to B.
   * Bounded by both the first and last arrival. No global travel cooldown. */
  retryAfterMs(scope:string, key:string, now=Date.now()):number {
    if (this.scope!==scope || !Number.isFinite(now)) return 0;
    const [a,b,c]=this.visits;
    if (!a || !b || !c || a.key!==c.key || b.key!==key || now<c.at) return 0;
    return Math.max(0, Math.min(a.at+90_000,c.at+45_000)-now);
  }
}
