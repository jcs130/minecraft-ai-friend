/** Only watches direct writes from this live attachment for which the driver
 * will not already emit a terminal event. Does not own a queue or replay work. */
export class ActionMonitor {
  private pending=new Map<string,{kind:string;due:number;probes:number}>();
  private finished=new Set<string>();

  watch(id:string,kind:string,now:number) {
    if (!/^[\w.:-]{1,160}$/.test(id) || !Number.isFinite(now) || !kind ||
        this.pending.has(id) || this.finished.has(id) || this.pending.size>=8) return false;
    this.pending.set(id,{kind,due:now+2500,probes:0});
    return true;
  }

  /** One original receipt per budget slot. The last probe leaves the original
   * ID in the unresolved set until an explicit lookup or a controller change. */
  take(now:number) {
    if (!Number.isFinite(now)) return;
    for (const [id,watch] of this.pending) {
      if (watch.due>now || watch.probes>=4) continue;
      watch.due=now+[3000,6000,12000,24000][watch.probes++];
      return {id,kind:watch.kind,last:watch.probes===4};
    }
  }

  has(id:string) { return this.pending.has(id); }

  finish(id:string) {
    const request=this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    this.finished.add(id);
    if (this.finished.size>256) this.finished.delete(this.finished.values().next().value!);
    return request.kind;
  }

  reset() { this.pending.clear(); this.finished.clear(); }
}
