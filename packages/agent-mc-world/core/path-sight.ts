import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { observedBlock } from './perception-sight.ts';
import { PathSurvey, surfaceUnchanged, type PathProbe } from './path-proof.ts';
import type { CheckResult } from './check.ts';

export function inspectGoalPath(survey: PathSurvey, scope:string, bot:Bot, probe:PathProbe): CheckResult {
  const p=bot.entity?.position;
  if (!scope || !p || ![p.x,p.y,p.z].every(Number.isFinite))
    return { verdict:'unknown', text:'待确认当前世界与位置后核对路面' };
  const read=loadedSurfaceReader(bot);
  return survey.verify(probe, scope, [Math.floor(p.x), Math.floor(p.y)-1, Math.floor(p.z)],
    (x,y,z)=>observedBlock(bot,{x,y,z}) ? read(x,y,z) : null,
    (at,id,jump)=>surfaceUnchanged(read,at,id,jump));
}

/** For collision checks or rechecking previously witnessed pavement only. */
export function loadedSurfaceReader(bot:Bot) {
  return (x:number,y:number,z:number) => {
    try {
      const b=bot.blockAt(new Vec3(x,y,z),false);
      if (!b) return null;
      return {state:b.name,solid:b.boundingBox==='block',
        cube:b.shapes?.some(s=>s[0]===0 && s[1]===0 && s[2]===0 && s[3]===1 && s[4]===1 && s[5]===1)===true};
    } catch { return null; }
  };
}
