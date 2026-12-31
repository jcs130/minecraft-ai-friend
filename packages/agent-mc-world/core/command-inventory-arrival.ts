import type { Bot } from 'mineflayer';
import { playerInvIn } from './inventory.ts';
import { Aborted, SkillBlocked } from './skill-context.ts';

/** A server pack parses its own authenticated command reply. Item uses the registry name. */
export type InventoryDebit = { debits: Readonly<Record<string, number>> };
export type InventoryArrivalMatcher = {
  (text:string): { item:string; moved:number } | { rejected:string } | null;
  /** Normalized, non-secret identity from the pack, e.g. source slot and limit.
   * Optional for transports that already have idempotent request IDs. */
  readonly transferKey?:string;
  /** Optional transfer out of the bag. The pack authenticates the command's
   * reply, the core independently requires every exact inventory decrease. */
  readonly debit?: (text:string) => InventoryDebit | { rejected:string } | null;
};

export function inventoryDebitMatcher(transferKey:string, debit:NonNullable<InventoryArrivalMatcher['debit']>):InventoryArrivalMatcher {
  if(!transferKey||transferKey.length>180)throw new RangeError('Invalid inventory transfer key');
  return Object.assign(()=>null,{transferKey,debit});
}

/** The caller owns dispatch once the command matches. Unmatched commands use normal chat. */
export type InventoryCommandDispatch = (bot: Bot, text: string, send: () => void, signal?: AbortSignal) =>
  Promise<string> | undefined;

export class CommandInventoryArrival {
  private readonly submitted=new WeakMap<Bot,Map<string,number>>();
  // Shared by typed commands, queued actions and direct chat. Only a real
  // dispatch starts the guard. A denial or identical probe never extends it.
  noteSubmitted(bot:Bot,match:InventoryArrivalMatcher|undefined,now=Date.now()):void {
    const key=match?.transferKey;
    if(!key||key.length>180)return;
    const rows=this.submitted.get(bot)??new Map<string,number>();
    rows.delete(key);
    rows.set(key,now);
    if(rows.size>32)rows.delete(rows.keys().next().value!);
    this.submitted.set(bot,rows);
  }

  duplicate(bot:Bot, match:InventoryArrivalMatcher|undefined, now=Date.now()):string|undefined {
    const key=match?.transferKey;
    const at=key?this.submitted.get(bot)?.get(key):undefined;
    if(at!==undefined&&now>=at&&now-at<12_000)
      return match?.debit ? '相同存放操作刚发过，本次未重复提交。只核对原回执和物资变化，未腾格请改选多余物资。'
        : '同一来源和数量刚发过取物命令，本次未重发。先核随身增量和来源剩余量，按实际缺口决定，不重复扣取。';
  }

  private pending?: { bot: Bot; afterSequence: number; receive: (text: string) => void };

  observe(bot: Bot, sequence: number, text: string): void {
    if (this.pending?.bot === bot && sequence > this.pending.afterSequence) this.pending.receive(text);
  }

  async send(bot: Bot, match: InventoryArrivalMatcher, afterSequence: number, send: () => void,
    signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Aborted();
    const previous=this.duplicate(bot,match);
    if(previous)throw new SkillBlocked(previous);
    if (this.pending) throw new SkillBlocked('上一条物资转移仍在核对回执，本次未发送。');
    const window = bot.currentWindow ?? bot.inventory;
    const before = new Map<string, number>();
    for (const item of playerInvIn(bot, window).items()) before.set(item.name, (before.get(item.name) ?? 0) + item.count);
    let reply: { item: string; moved: number } | InventoryDebit | undefined;
    let close!: () => void;
    try {
      return await new Promise<string>((resolve, reject) => {
        let sent = false;
        const check = () => {
          if (!sent || !reply) return;
          if('debits' in reply){
            const rows=Object.entries(reply.debits);
            if(!rows.length||rows.length>36||rows.some(([id,n])=>!/^[a-z0-9_]+$/.test(id)||!Number.isSafeInteger(n)||n<=0))return;
            const remaining=new Map<string,number>();
            for(const it of playerInvIn(bot,window).items())remaining.set(it.name,(remaining.get(it.name)??0)+it.count);
            if(rows.every(([id,n])=>(before.get(id)??0)-(remaining.get(id)??0)===n))
              resolve('存放回执与随身减少量一致：'+rows.slice(0,5).map(([id,n])=>id+'×'+n).join('、')+(rows.length>5?'等'+rows.length+'类':'')+'。');
            return;
          }
          const { item: name } = reply;
          const now = playerInvIn(bot, window).items().reduce((n, item) => n + (item.name === name ? item.count : 0), 0);
          if (now - (before.get(reply.item) ?? 0) >= reply.moved) {
            resolve(`服务端回执与随身背包增量一致：${reply.item} ×${reply.moved}。`);
          }
        };
        const interrupted = () => reject(new Aborted('物资转移期间身体或连接已改变；先核对本人库存，不自动重发'));
        const switchedWindow = () => reject(new SkillBlocked('物资转移期间库存窗口已切换；结果待核对，请先读取本人库存。', [], 'server'));
        const timeout = setTimeout(() => reject(new SkillBlocked(match.debit
          ? (reply ? '存放回执已到，随身减少量尚未核实。请核对背包和去向，勿重发。'
            : '存放命令已发，未收到匹配回执。先核实背包和去向，勿重发。')
          : reply && 'item' in reply
          ? `服务端报告转入 ${reply.item} ×${reply.moved}，本人库存增量尚未核实。先核对物品，不要重发。`
          : '取物命令已发送，未在期限内收到匹配的服务端回执。先核对本人背包和来源槽，不要重发。', [], 'server')), 3_000);
        this.pending = { bot, afterSequence, receive: text => {
          if (reply) return;
          const result = match.debit ? match.debit(text) : match(text);
          if (!result) return;
          if ('rejected' in result) { reject(new SkillBlocked(result.rejected, [], 'server')); return; }
          reply = result;
          check();
        } };
        close = () => {
          this.pending = undefined;
          clearTimeout(timeout);
          signal?.removeEventListener('abort', interrupted);
          window.off('updateSlot', check);
          bot.off('end', interrupted);
          bot.off('death', interrupted);
          bot.off('respawn', interrupted);
          bot.off('windowOpen', switchedWindow);
          bot.off('windowClose', switchedWindow);
        };
        window.on('updateSlot', check);
        bot.on('end', interrupted);
        bot.on('death', interrupted);
        bot.on('respawn', interrupted);
        bot.on('windowOpen', switchedWindow);
        bot.on('windowClose', switchedWindow);
        signal?.addEventListener('abort', interrupted, { once: true });
        send();
        this.noteSubmitted(bot,match);
        sent = true;
        check();
      });
    } finally { close?.(); }
  }
}
