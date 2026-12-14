import { AutonomySession, type ObjectiveSample } from 'agent-mc-world/autonomy';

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
  local:'用现有位置和最近的 numen_survey 确认一段安全可走的路线。没有新证据就停止原方向试走。',
  stock:'用 numen_inventory 核对真实缺料或装备，挑一件能用已有物资完成的准备工作，以实际增量为准。',
  resume:'按本人当前要求做一项能验证的行动。区分建筑参考点和可通行入口，优先采用委托详情或看板给出的入口，再现场确认。进度以本人回执为准。',
};

type Objective = ObjectiveSample & {missing?:string[]};
type Fact = {kind:'journal';objectives:Objective[];observedAt:number;partial?:boolean;total?:number}
  | {kind:'detail';key:string;phase:string;progress:number;target:number};

/** Translates the server profile into scoped core facts and body capabilities. */
export class SeatActivities {
  readonly session = new AutonomySession();
  private natural?: string;
  private partial=false;
  private previous?: string;
  private lastDetail?: string;
  private historyKey?: string;

  observe(raw:unknown,id:string,now=Date.now()) {
    const frame=raw as Fact | undefined;
    if (frame?.kind==='journal' && Array.isArray(frame.objectives)) {
      this.partial=frame.partial===true;
      if (!this.session.observe(frame.objectives,frame.observedAt,now,frame.partial,frame.total)) return;
      const goal=this.session.focus(now);
      if (goal?.instance!==this.previous) this.lastDetail=undefined;
      this.previous=goal?.instance;
      this.natural=frame.objectives.find(g=>g.missing?.includes('natural_structure_interior'))?.instance;
    } else if (frame?.kind==='detail') {
      const goal=this.session.focus(now);
      // An unversioned detail can corroborate an obstacle but never advance
      // or replace a run. A mismatch requires an authoritative new sample.
      if (!goal || goal.key!==frame.key) return;
      if (goal.progress!==frame.progress || goal.target!==frame.target) {
        this.session.invalidate(now);
        return;
      }
      if (frame.phase==='find_target' && goal.instance===this.natural) {
        if (this.lastDetail===id) return;
        this.lastDetail=id;
        this.note(id,'local','unchanged',now);
      } else this.lastDetail=undefined;
    }
  }

  afterArrival(check:SeatCheck, id:string, dimension:string, start:number[], end:number[], now=Date.now()) {
    if (check.idle!==true) return '';
    const advice=this.session.routeReview(id,dimension,start,end,now);
    if (!advice) return '';
    const place='本段实际落脚 '+dimension+' ('+end.join(',')+')，出发点 ('+start.join(',')+')。到达只证明移动，任务进度以本人回执为准。';
    return place+(advice==='survey'
      ? '若仍需探路，依据新位置的 numen_survey 选择不同的安全落点。'
      : '先比较前后证据。没有进展就停止沿原方向试走，保留任务，换一件能验证的工作。');
  }

  note(id:string, optionId:'stock'|'local', outcome:'advanced'|'blocked'|'unchanged',now=Date.now()) {
    this.session.outcome(id,optionId,outcome,now);
  }

  describe(check:SeatCheck, mode:'initial'|'inspect'|'replan'|'wait', now=Date.now()):string {
    if (!check.idle || mode==='wait' || this.session.waiting) return '';
    const goal=this.session.focus(now);
    const h=check.history;
    const past=!goal && h?.stale===true && h.scope==='historical' && typeof h.observedAt==='number' &&
      h.observedAt<=now && h.observedAt>=now-86400000;
    const items=past && Array.isArray(h?.objectives) ? h.objectives : [];
    const item=items.find(x=>x?.kind==='contract') ?? items[0];
    const known=item && /^[a-z][a-z0-9_]{0,47}$/.test(item.id) && /^[a-z_]{1,24}$/.test(item.kind);
    const source=goal?.key ?? (known ? item.kind+':'+item.id : undefined);
    if (!goal && source && source!==this.historyKey) this.session.invalidate(now-1);
    this.historyKey=source;
    const natural=goal ? goal.instance===this.natural : known && item.missing?.includes('natural_structure_interior');
    const sample=goal ?? item;
    const count=Number.isSafeInteger(sample?.progress) && Number.isSafeInteger(sample?.target)
      ? ' '+sample.progress+'/'+sample.target : '';
    const clue=source ? (goal?'当前本人记录 ':'上次本人记录（仅历史，先验现状）')+source+count+'。'+
      (natural?'缺天然结构内部探索证据。看板中的实际入口和地表参考点可能不同。手挖矿道、同名副本不能证明达标。':'') : '';
    const advice=this.session.advise(now,[
      {id:'resume',kind:'resume',available:!!goal,value:8},
      {id:'alternative',kind:'explore',available:true,value:10},
      {id:'journal',kind:'inspect',available:mode!=='replan' && !goal,value:9},
      {id:'local',kind:'explore',available:true,value:7,cost:1},
      {id:'stock',kind:'prepare',available:true,value:5},
    ],mode==='replan');
    const cue=advice.reason==='verify_completion_and_delivery' ? '核对原任务的交付和领奖条件，达标不代表已交付。'
      : advice.optionId==='alternative' && advice.alternative ? '保留当前场次，先转做另一项在办目标 '+advice.alternative.key+'，按本人任务详情确认要求。'
      : cues[advice.optionId as keyof typeof cues];
    if (!cue) return '';
    const incomplete=this.partial && mode==='replan' && !advice.alternative ?
      '当前页未列全，请用 /mycli journal mine --json 找另一项在办任务。' : '';
    const approach=goal && natural && this.lastDetail && goal.progress===0 &&
      (advice.optionId==='resume' || advice.optionId==='local')
      ? '寻找天然结构时，若仅有 XZ 参考点，优先用 numen_move 传整数 x、z、column:true 和当前 dimension，省略 y。每轴限 64 格，远处先选近途点。水平接近后勘察实际入口，查公会进度确认入内。' : '';
    return clue+incomplete+cue+approach+' 明确等待、停手或未决请求优先。不要重复接取、弃单或重放。与同伴分工须有本人同意。';
  }
}
