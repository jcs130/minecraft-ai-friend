import type { Bot } from 'mineflayer';
import type { SkillCall } from './skills.ts';
import { bodyInWater, headInWater } from './terrain.ts';
import { sameWaterLanding } from './water-voyage.ts';
import { normalizeDimension } from './escape.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';

type Point = { time:number; x:number; y:number; z:number };
type Landing = Point & { wet:boolean; tx:number; tz:number };
type Session = { bot:WeakRef<Bot>; dimension:string; revision:number; recent:Point[]; excavation?:Point; landings?:Landing[] };

/** A horizontal retry must drop Y, not Z. Remember the actual resolved XYZ
 * for a short sequence of local work, even across an intervening build or
 * a successful arrival. Don't rewrite a destination or advance a task. */
export class LocalDestinationHistory {
  private session?:Session;
  clear() { this.session=undefined; }

  private matches(s:Session, bot:Bot) {
    return s.bot.deref()===bot && s.dimension===worldDimensionOf(bot) && s.revision===readWorldIdentity(bot).revision;
  }

  // This is the endpoint actually reached, not the requested coordinate.
  // Keep only the last two outings and returns. Work, failure or teleport
  // invalidates the sequence rather than treating an intentional trip as a loop.
  private landing(s: Session, bot: Bot, call: SkillCall | undefined, now: number): void {
    const p = bot.entity?.position;
    if (!p || !bot.blockAt || (bot as Bot & {vehicle?:unknown}).vehicle || bot.entity.vehicle ||
        !call || call.skill !== 'goto' || call.dryRun || !call.at.every(Number.isSafeInteger)) {
      delete s.landings;
      return;
    }
    const wet = bodyInWater(bot) || headInWater(bot);
    if (wet ? !call.groundY : !bot.entity.onGround) {
      delete s.landings;
      return;
    }
    const point = {time:now, x:Math.floor(p.x), y:Math.floor(p.y), z:Math.floor(p.z),
      wet, tx:call.at[0] as number, tz:call.at[2] as number};
    s.landings = [...(s.landings ?? []).slice(-3), point];
  }

  waterReentry(bot: Bot, move: SkillCall, now: number): string | undefined {
    const s = this.session;
    if (!s || move.skill !== 'goto' || !move.groundY || move.dryRun || move.walkOnly
        || !this.matches(s, bot) || !move.at.every(Number.isSafeInteger)
        || (move.dimension && normalizeDimension(move.dimension) !== s.dimension)) return;
    const track = s.landings;
    if (track?.length !== 4 || track.some((v,i) => v.wet !== (i%2===0) || v.time > now || now-v.time > 60_000)) return;
    const [a, b, wet, bank] = track;
    const [tx,,tz] = move.at as [number,number,number];
    const p = bot.entity?.position;
    if (!p || Math.floor(p.x) !== bank.x || Math.floor(p.y) !== bank.y || Math.floor(p.z) !== bank.z
        || Math.hypot(tx-bank.x,tz-bank.z) > 6 || Math.abs(bank.y-wet.y) > 2
        || Math.hypot(a.x-wet.x, a.y-wet.y, a.z-wet.z) > 1.5
        || Math.hypot(b.x-bank.x, b.y-bank.y, b.z-bank.z) > 1.5
        || Math.hypot(tx-a.tx,tz-a.tz) > 1 || Math.hypot(tx-wet.tx,tz-wet.tz) > 1) return;
    try { if (!sameWaterLanding(bot, wet, tx, tz)) return; }
    catch { delete s.landings; return; }
    return '两次按水平坐标到达都仍在水中，随后又回到岸边。当前站稳在 ['+
      [bank.x,bank.y,bank.z]+']，未再次入水。要上岸请沿干地走或给出可站的三维落脚格；要下水请明确使用 swim。';
  }

  record(bot:Bot, call:SkillCall|undefined, failed:boolean, now=Date.now(), singleMove=false):void {
    if (this.session && !this.matches(this.session,bot)) this.clear();
    // A precise excavation failure describes only the last interaction.
    if (this.session) delete this.session.excavation;
    if (singleMove && !failed && call?.skill === 'goto') {
      const s = this.session ??= {bot:new WeakRef(bot), dimension:worldDimensionOf(bot),
        revision:readWorldIdentity(bot).revision, recent:[]};
      // A disconnect or a just-unloaded column must not swallow a terminal receipt.
      try { this.landing(s,bot,call,now); }
      catch { delete s.landings; }
    } else if (this.session) delete this.session.landings;
    if (!call || ('dryRun' in call && call.dryRun)) return;
    const point = call.skill==='goto' && !call.groundY
      && (!call.dimension || normalizeDimension(call.dimension)===worldDimensionOf(bot)) ? call.at
      : failed && call.skill==='excavate' && call.shape==='box' && call.anchors.length===2
        && call.anchors[0].every((n,i)=>n===call.anchors[1][i]) ? call.anchors[0] : undefined;
    if (!point || !point.every(Number.isSafeInteger)) return;
    const [x,y,z]=point as [number,number,number];
    const hit={time:now,x,y,z};
    const s=this.session??={bot:new WeakRef(bot), dimension:worldDimensionOf(bot),
      revision:readWorldIdentity(bot).revision, recent:[]};
    if (call.skill==='excavate') s.excavation=hit;
    else {
      s.recent=[hit,...s.recent.filter(p=>now>=p.time && now-p.time<=90_000 &&
        (x!==p.x || y!==p.y || z!==p.z))].slice(0,8);
    }
  }

  correction(bot:Bot, call:SkillCall, now:number):string|undefined {
    const s=this.session, p=bot.entity?.position;
    if (!s || !p || call.skill!=='goto' || !call.groundY || call.dryRun ||
      (call.dimension && normalizeDimension(call.dimension)!==s.dimension)) return;
    if (!this.matches(s,bot)) {this.clear();return;}
    const candidates=s.excavation ? [s.excavation,...s.recent] : s.recent;
    const matches=candidates.filter(a=>now>=a.time && now-a.time<=(s.excavation===a ? 30_000 : 90_000)
      && call.at[0]===a.x && call.at[2]===a.y && a.y!==a.z && Math.hypot(p.x-a.x,p.z-a.z)<=16
      && Math.hypot(p.x-a.x,p.z-a.y)>=64);
    const recent=matches[0];
    if (!recent) return;
    const {x,y,z}=recent;
    const local=[...new Set(matches.map(a=>'['+x+','+a.z+']'))].slice(0,3);
    return '近期作业坐标 ['+[x,y,z]+']。二维 goto 按 [x,z] 读，['+[x,y]+'] 会把高度当成 z，走约 '+
      Math.round(Math.hypot(p.x-x,p.z-y))+' 格。若在原处作业，核对水平位置 '+local.join(' 或 ')+
      ' 与实际可站高度。确需远行请核实后给出完整三维坐标。未移动，原队列保留。';
  }
}
