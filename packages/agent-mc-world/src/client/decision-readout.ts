/** Text only. Hosts keep the SDK response, full server correlation and journal.
 * Transform only formats we recognize. Never shorten server content, a failure,
 * an unknown protocol, a page or a receipt that has already been annotated. */
type Dict=Record<string,unknown>;
const record=(value:unknown):value is Dict=>!!value && typeof value==='object' && !Array.isArray(value);

function replyView(text:string, data:unknown):string|undefined {
  if (!record(data) || data.phase!=='replied' || !record(data.reply) || data.reply.ok===false ||
      data.outcomeUnknown!==false || data.requestNonce!==false || data.goal_completed!==false ||
      data.next_safe_read!=null || data.next_cursor!=null || typeof data.requestId!=='string') return;
  const split=text.indexOf('\n');
  if (split<0 || !text.startsWith('A matching server reply was observed.')) return;
  const shown:unknown=JSON.parse(text.slice(split+1));
  if (!record(shown) || shown.requestId!==data.requestId || shown.phase!=='replied' ||
      shown.requestNonce!==false || shown.goal_completed!==false || shown.outcomeUnknown!==false ||
      !record(shown.reply) || shown.reply.ok===false || shown.query!==data.query ||
      typeof shown.generation!=='string' || shown.generation!==data.generation ||
      shown.sentAt!==data.sentAt || shown.offset!==undefined || shown.next_safe_read!=null) return;
  // generation contains the transport address. The host already supplies
  // world/account scope. Preserve the original query, time interval, id,
  // all business fields and all negative evidence about goal completion.
  const {generation, username, afterSequence, sentAtMs, ...facts}=shown;
  return '匹配到回复，无请求随机码，不能唯一归因或证明目标完成。\n'+JSON.stringify(facts);
}

function bagView(text:string):string|undefined {
  if (!text.startsWith('{')) return;
  const view:unknown=JSON.parse(text);
  if (!record(view) || view.protocol!=='agent-mc/inventory-slots/v1' || view.scope!=='self' ||
      view.slotSpace!=='player-window' || view.filter!==null || view.category!=null ||
      !record(view.occupiedTable) || typeof view.note!=='string' || !view.note.endsWith('移走整堆后复查 freeSlots。')) return;
  const note=(view.multiStackTotals ? 'multiStackTotals含变体，已计入各堆。' : '')+
    '每行一堆，count是堆内数量。inventorySlot 0–35、windowSlot 9–44指本人同一格，容器另查。腾格要移整堆，再查freeSlots。';
  return JSON.stringify({...view,note});
}

export class DecisionReadoutWindow {
  private scope?:string;
  private readonly help=new Map<string,{digest:string;at:number}>();

  reset() { this.help.clear(); this.scope=undefined; }

  text(scope:string, name:string, args:Dict, reply:{text?:string;failed?:boolean;execution?:unknown;data?:unknown},
    digest:(text:string)=>string, now=Date.now()):string|undefined {
    const text=reply.text;
    if (!scope || reply.failed || reply.execution || !text || text.length<240 || text.length>65536) return;
    if (this.scope!==scope) { this.reset(); this.scope=scope; }
    try {
      if (name==='mc_query') return replyView(text,reply.data);
      if (name==='mc_bag' && args.detail==='slots') return bagView(text);
      if (name!=='mc_help' || !text.startsWith('技能完整说明:\n')) return;
      const aligned=text.replace(/^[ \t]+/gm,'').replace(/} {3,}/g,'} ');
      if (typeof args.skill!=='string' || !/^[a-z_]{2,64}$/.test(args.skill) ||
          Object.keys(args).length!==1 || aligned.length<640) return aligned;
      const previous=this.help.get(args.skill), id=digest(text);
      if (!previous || id!==previous.digest || now<previous.at || now-previous.at>=60_000) {
        this.help.set(args.skill,{digest:id,at:now});
        if (this.help.size>24) this.help.delete(this.help.keys().next().value!);
        return aligned;
      }
      // Never renew the window on a hit. skills:[...] always requests the
      // complete manual, even after a handoff. Keep the first usage example.
      const signature=aligned.split('\n').slice(1).find(s=>s.startsWith('{"skill":') && s.length<=260);
      return ['同一技能说明未变。完整重读用 mc_help '+JSON.stringify({skills:[args.skill]})+
        '。按实际回执调整参数，示例不证明现场可用。',signature].filter(Boolean).join('\n');
    } catch { return; }
  }
}
