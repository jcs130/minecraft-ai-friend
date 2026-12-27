/** Displacement evidence across independently finished short walks. The caller
 * records actual positions, never requested destinations, and clears on combat
 * or productive work. No pathfinding, goal change or admission decision here. */
type Point = { x: number; y: number; z: number };
type Leg = { from: Point; to: Point; at: number; distance: number };
const WINDOW_MS = 150_000;
const GAP_MS = 65_000;
const distance = (a: Point, b: Point) => Math.hypot(a.x-b.x, a.z-b.z);
const valid = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
const copy = ({x,y,z}: Point): Point => ({x,y,z});

export class LocalRouteLoop {
  private scope = '';
  private legs: Leg[] = [];
  private warning?: { at: number; center: Point; text: string };

  clear(): void {
    this.scope = '';
    this.legs = [];
    this.warning = undefined;
  }

  record(scope: string, from: Point, to: Point, now: number): string {
    const last = this.legs.at(-1);
    if (scope !== this.scope || last && (now < last.at || now - last.at > GAP_MS ||
      distance(last.to,from) > 1.5 || Math.abs(last.to.y-from.y) > 1)) this.clear();
    const moved = distance(from,to);
    if (!scope || !Number.isFinite(now) || !valid(from) || !valid(to) ||
      moved > 12 || Math.abs(from.y-to.y) > 1.5) {
      this.clear();
      return '';
    }
    this.scope = scope;
    if (moved < .75) return '';
    this.legs.push({from:copy(from), to:copy(to), at:now, distance:moved});
    while (this.legs.length > 24 || now - this.legs[0]!.at > WINDOW_MS) this.legs.shift();

    // Scan recent suffixes: an earlier approach to this area is not itself a
    // loop. Require an excursion before revisiting a prior (possibly interior)
    // position, not just adjacent waypoints along the same path.
    let minX = to.x, maxX = to.x, minZ = to.z, maxZ = to.z, low = to.y, high = to.y;
    let walked = 0, furthest = 0, returned = false;
    for (let i = this.legs.length - 1; i >= 0; i--) {
      const leg = this.legs[i]!;
      const a = leg.from, b = leg.to;
      minX = Math.min(minX,a.x,b.x); maxX = Math.max(maxX,a.x,b.x);
      minZ = Math.min(minZ,a.z,b.z); maxZ = Math.max(maxZ,a.z,b.z);
      low = Math.min(low,a.y,b.y); high = Math.max(high,a.y,b.y);
      if (maxX-minX > 8 || maxZ-minZ > 8 || high-low > 1.5) break;
      walked += leg.distance;
      const net = distance(a,to);
      furthest = Math.max(furthest, distance(b,to));
      if (furthest >= 2.5 && (net <= 1.25 || distance(b,to) <= 1.25)) returned = true;
      if (!returned || this.legs.length-i < 4 || walked < 10 || now-leg.at < 35_000 || net > walked * .45) continue;
      const text = `近 ${Math.round((now-leg.at)/1000)} 秒有 ${this.legs.length-i} 段短途移动，累计约 ${Math.round(walked)} 格又回到走过的位置。保留原目标，改走未试过的侧路，或先补给再续程。`;
      this.warning = {at:now, center:{x:(minX+maxX)/2, y:(low+high)/2, z:(minZ+maxZ)/2}, text};
      return text;
    }
    this.hint(scope,to,now);
    return '';
  }

  hint(scope: string, here: Point, now: number): string {
    const note=this.peek(scope,here,now);
    if(this.warning && !note)this.clear();
    return note;
  }

  // Passive facts must never alter the evidence seen by a later action.
  peek(scope: string, here: Point, now: number): string {
    const warning = this.warning;
    if (!warning) return '';
    const {center, at} = warning;
    if (this.scope !== scope || !valid(here) || !Number.isFinite(now) || now < at || now-at > GAP_MS ||
      Math.abs(here.y-center.y)>1.5 || distance(here,center)>6) {
      return '';
    }
    return warning.text;
  }
}

export type UnarmedInterruption = 'unarmed-hit' | 'unarmed-contact';

/** One sample per distinct walk dispatch or passive unarmed engagement.
 * The owner only carries the walk trace across a confirmed unarmed suspend.
 * A hit packet or an ordinary combat tick never increments the counter. */
export class LocalRetreatSeries {
  private entries: Array<{from:Point;at:number;remaining?:number;contact?:boolean}> = [];
  private entity?: WeakRef<object>;
  private scope?: string;
  clear(): void {
    this.entries.length=0;
    this.scope=undefined;
    this.entity=undefined;
  }
  /** Mark the interrupted dispatch once. More damage packets do not add samples. */
  markContact(): void {
    const last = this.entries.at(-1);
    if (last?.remaining !== undefined) last.contact = true;
  }
  record(entity:object, scope:string|null, p:Point, now:number, remaining?:number) {
    if (!scope || !valid(p) || !Number.isFinite(now) ||
        (remaining!==undefined && (!Number.isFinite(remaining) || remaining<0))) {
      this.clear();
      return;
    }
    if (this.entity?.deref()!==entity || this.scope!==scope) {
      this.clear();
      this.entity=new WeakRef(entity);
      this.scope=scope;
    }
    const last=this.entries.at(-1);
    if (last && (now<last.at || now-last.at>60_000 ||
        (remaining===undefined)!==(last.remaining===undefined))) this.entries.length=0;
    // Only a continuous local suffix counts. A real departure, climbing out,
    // or closing the remaining distance starts a fresh period of observation.
    while (this.entries.length && now-this.entries[0]!.at>150_000) this.entries.shift();
    if (this.entries.some(e=>distance(p,e.from)>8 || Math.abs(p.y-e.from.y)>3) ||
        (remaining!==undefined && this.entries[0]?.remaining!==undefined &&
        remaining<=this.entries[0].remaining-2)) this.entries.length=0;
    // A close-range defence loses sight and hands back the body every few
    // seconds. Count completed interruptions of this same short stretch only.
    if (remaining !== undefined && this.entries.length >= 4) {
      const recent = this.entries.slice(-4);
      const elapsed = now - recent[0]!.at;
      if (elapsed >= 12_000 && elapsed <= 30_000 && recent.every(e =>
          e.contact && distance(p,e.from) <= 3 && Math.abs(p.y-e.from.y) <= 1 &&
          e.remaining !== undefined && remaining > e.remaining - 1)) {
        this.clear();
        return { repeats: recent.length, seconds: Math.floor(elapsed/1000), contact: true };
      }
    }
    const first=this.entries[0];
    const repeats=this.entries.length;
    if (first && repeats>=4 && now-first.at>=60_000) {
      this.clear();
      return {repeats,seconds:Math.floor((now-first.at)/1000)};
    }
    this.entries.push({from:copy(p),at:now,remaining});
    if (this.entries.length>32) this.entries.shift();
  }
}
