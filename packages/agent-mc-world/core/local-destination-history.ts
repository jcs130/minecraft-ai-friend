import type { Bot } from 'mineflayer';
import type { SkillCall } from './skills.ts';
import { normalizeDimension } from './escape.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';

type Point = { time:number; x:number; y:number; z:number };
type Session = { bot:WeakRef<Bot>; dimension:string; revision:number; recent:Point[]; excavation?:Point };

/** A horizontal retry must drop Y, not Z. Remember the actual resolved XYZ
 * for a short sequence of local work, even across an intervening build or
 * a successful arrival. Don't rewrite a destination or advance a task. */
export class LocalDestinationHistory {
  private session?:Session;
  clear() { this.session=undefined; }

  private matches(s:Session, bot:Bot) {
    return s.bot.deref()===bot && s.dimension===worldDimensionOf(bot) && s.revision===readWorldIdentity(bot).revision;
  }

  record(bot:Bot, call:SkillCall|undefined, failed:boolean, now=Date.now()):void {
    if (this.session && !this.matches(this.session,bot)) this.clear();
    // A precise excavation failure describes only the last interaction.
    if (this.session) delete this.session.excavation;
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
