import { ActivityPlanner, type ActivityFrame } from 'agent-mc-world/autonomy';

export interface SeatCheck {
  idle: boolean;
  history?: {
    scope?: string; stale?: boolean; observedAt?: number;
    objectives?: Array<{id:string; kind:string; progress?:number; target?:number; phase?:string; missing?:string[]}>;
    blockers?: string[];
  };
}

const cues = {
  journal:'先用 numen_command 读取 /mycli journal mine --json，确认本人当前任务、期限和下一步。已有新鲜状态就直接用它。',
  local:'可用 numen_status 核实身体世界和威胁，必要时 numen_survey 查邻近落脚点。确认安全、权限和当前目标后再选一段可验证的短途探索。',
  stock:'可用 numen_inventory 核对真实缺料或装备，挑一件能用已有物资完成的准备工作，以实际增量为准。',
};

/** A past journal can motivate an inspection, never authorize work. */
export class SeatActivities {
  private readonly planner = new ActivityPlanner();
  private recent?: ActivityFrame['evidence'];
  private source?: string;


  note(id:string, optionId:'stock'|'local', outcome:'advanced'|'blocked') {
    this.recent={id,optionId,outcome};
  }

  describe(check:SeatCheck, mode:'initial'|'inspect'|'replan'|'wait', now=Date.now()):string {
    if (!check.idle || mode==='wait') return '';
    const h=check.history;
    const past=h?.stale===true && h.scope==='historical' && typeof h.observedAt==='number' &&
      h.observedAt<=now && h.observedAt>=now-86400000;
    const items=past && Array.isArray(h?.objectives) ? h.objectives : [];
    const item=items.find(x=>x?.kind==='contract') ?? items[0];
    const known=item && /^[a-z][a-z0-9_]{0,47}$/.test(item.id) && /^[a-z_]{1,24}$/.test(item.kind);
    const source=known ? item.kind+':'+item.id : undefined;
    const natural=known && item.kind==='contract' && item.missing?.includes('natural_structure_interior');
    const count=known && Number.isSafeInteger(item.progress) && Number.isSafeInteger(item.target)
      ? ' '+item.progress+'/'+item.target : '';
    const clue=known ? '上次本人记录（仅历史，先验现状）'+source+count+'。'+
      (natural?'上次缺天然结构内部探索证据。先确认要求的世界和结构，手挖矿道、同名副本不能证明达标。':'') : '';
    const evidence=this.source===source ? this.recent : undefined;
    this.recent=undefined;
    this.source=source;
    const advice=this.planner.plan({nowMs:now,ready:true,
      goal:source ? {id:source,blocked:mode==='replan'} : undefined, evidence,
      options:[
        {id:'journal',kind:'inspect',available:mode!=='replan',value:9},
        {id:'local',kind:'explore',available:true,value:7,cost:1},
        {id:'stock',kind:'prepare',available:true,value:5},
      ]});
    const cue=cues[advice.optionId as keyof typeof cues];
    if (!cue) return '';
    const purpose=mode==='initial' ? '身体接入后，若当前可自主活动，请为这一轮选一个有可验证结果的游戏目标。' : '';
    return purpose+clue+cue+' 能做就用实际工具验证下一步，仅说打算做什么无法改变现场。'+' 明确等待、停手或未决请求优先。不要重复接取、弃单或重放。与同伴分工须有本人同意。';
  }
}
