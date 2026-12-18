import { zhName } from './names.ts';
import type { Bot } from 'mineflayer';
import { inventoryReadState } from './inventory-window-sync.ts';
import type { GoalMaterialRow } from './goal-materials.ts';

const supply = /(?:缺|求|借|给我|送我|有没|你有|哪有|需要|还差|哪里能|能给|来源|哪里找|哪里挖)/u;
const literal = /(?:指令|命令|英文|翻译|原名|全称|编号|物品名|代码|[\/@#\x60]|名称|\bID\b)/iu;
type Items = Record<string,unknown>;

/** Reject only a current possession claim matching the next, not-yet-started
 * acquisition. This is not a test for whether someone ever obtained an item.
 * No broad "all ready" checks: a speaker may be discussing a different job. */
export function prematureSupplyClaim(text: string, bot: Bot | null | undefined, synced: boolean, pending?: string) {
  if (!pending || !bot || !synced || bot.currentWindow || text.length > 512 || literal.test(text)
    || !/(?:到手|拿到|取到|捡到|采到|砍到|合成好)/u.test(text)
    || /[“”「」‘’"'？?]|(?:你|他|她|咱们|我们|谁|有人|别人|听说|说过|问|帮忙|借|需要|如果|假如|要是|能不能|等到|一旦|还没|没有|刚才|之前|上次|昨天|已经用|用掉|存了|放进|送给|交给|丢了|不在)/u.test(text)) return;
  const id = pending.replace(/^minecraft:/u, '');
  if (!/^[a-z][a-z0-9_]{0,63}$/u.test(id) || !Object.hasOwn(bot.registry?.itemsByName ?? {}, id)) return;
  const name = zhName(id);
  if (!/^[\p{Script=Han}]{2,20}$/u.test(name)) return;
  const claim = new RegExp('^(?:我(?:已经|刚刚|刚)?(?:拿到|取到|捡到|采到|砍到|合成好)(?:了' + name + '|' + name + '了)'
    + '|(?:[东西南北]{1,2}[边面侧][\\p{Script=Han}]{0,10}的)?' + name + '(?:已经)?到手了)[啦啊呀哟]?$','u');
  if (!text.split(/[\s，,。！!；;~～…]+/u).some(part => claim.test(part))) return;
  const inventory = bot.inventory;
  if (!inventory?.slots || inventory.slots.length < 45 || inventory.selectedItem
    || inventoryReadState(bot, synced).phase !== 'ready'
    || inventory.slots.some(stack => stack?.name === id && stack.count > 0)
    || bot.heldItem?.name === id) return;
  return { failed: true as const,
    text: '未发送。还在赶路，下一步尚未执行，随身未见' + name + '。等实际入包再报获取；可以说正在找，别重复派单。',
    data: { status: 'noop', code: 'SUPPLY_NOT_YET_ACQUIRED', sent: false, terminal: true, retryable: false, goal_completed: false } };
}

// Never touch a player, command, deliberate identifier, or non-Chinese message.
// Translate only item positions in a Chinese supply request.
export function supplyWording(text:string, items?:Items, players?:Items):string {
  if (!items || text.length>512 || !supply.test(text) || literal.test(text)) return text;
  return text.replace(/(?<![a-zA-Z0-9_.:-])([a-z][a-z0-9_]{1,48})(?![a-zA-Z0-9_.:-])/gu,
    (value:string,id:string,offset:number)=>{
      if (!Object.hasOwn(items,id) || Object.keys(players??{}).some(p=>p.toLowerCase()===id)) return value;
      if (!/(?:有|缺|给我|差|弄|送我|求|借|做|找|需要|和|、|及|或|[0-9]个?)\s*$/u.test(text.slice(0,offset))
        && !/^(?:来源|在哪|怎么合成)/u.test(text.slice(offset+id.length))) return value;
      const name=zhName(id);
      return /^[\p{Script=Han}]{1,20}$/u.test(name) ? name : value;
    });
}

// A request for the same small set of supplies is still a repeat if the
// language or order changed. Recipient, channel and reply epoch are checked
// by the caller. Never dedup an offer, correction, quantity change or thanks.
export function supplyRequest(text:string) {
  if (text.length>256 || literal.test(text) || /(?:谢谢|不用|不缺|不需要|给你|还你|多少|换成|不是|够了|多了|[0-9])/u.test(text)) return;
  const match=/(?:还缺|缺|需要|还差)([\p{Script=Han}、]{1,28})[，。！!, ]+你有([\p{Script=Han}]{1,12})吗/u.exec(text);
  if (!match) return;
  const parts=match[1].split(/[和、或]/u);
  if (!parts.includes(match[2]) || parts.some(s=>s.length<1 || s.length>8)) return;
  return [...new Set(parts)].sort().join('|');
}

/** Only an explicit personal shortage can be contradicted by a live carried
 * count. Stored stacks, someone else's needs and new quantities are not proof. */
export function disprovedShortage(text:string, rows: readonly Pick<GoalMaterialRow,'item'|'required'|'carried'>[]) {
  if (!supply.test(text) || literal.test(text) || /(?:另|备用|额外|[0-9]|你缺|你还|他缺|她缺|别人|还有人|谁缺|谁需要|不缺|之前|刚才|刚刚|本来|换|多要)/u.test(text)) return;
  for (const r of rows) {
    if (!(r.required>0 && r.carried>=r.required)) continue;
    const item=zhName(r.item);
    if (!/^[\p{Script=Han}]{1,20}$/u.test(item)) continue;
    if (new RegExp('(?:我(?:还|正)?缺|我还差|我需要|(?:^|[，。！？ ])(?:还缺|还差|缺))'+item+'(?:[了啊吗，。！？、和 ]|$)','u').test(text))
      return item+'随身'+r.carried+'，当前目标需'+r.required+'，已足。若有新用途先核对用量。';
  }
}

/** An explicitly named ingredient -> output in our own delivered request.
 * Never derive a purpose from inbound/private content or the recipe catalog. */
export function requestedUse(text:string) {
  if (text.length > 256 || literal.test(text) || /(?:不缺|不用|之前|其实|不是|还有人|别人|你缺|她缺|他缺)/u.test(text)) return;
  const m=/(?:还差|差|缺|需要)(?:\d{1,3}[个根份块]?)?([\p{Script=Han}]{1,10}?)(?:来做|做|合成|制作)([\p{Script=Han}]{1,10})[，。！!, ]+你有\1吗/u.exec(text);
  if (m) return { ingredient:m[1], product:m[2] };
}

// A switch from whisper to public must not restart the same procurement.
// Keep the pair only in the existing bounded, connection-local outbox.
export function repeatedIngredient(text:string, now:number,
  sent:readonly {at:number;use?:ReturnType<typeof requestedUse>}[],
  verified:readonly Pick<GoalMaterialRow,'item'|'required'|'carried'>[],
  needs:readonly Pick<GoalMaterialRow,'item'|'required'|'carried'>[]) {
  if (text.length>256 || literal.test(text) || /(?:另|备用|额外|[0-9]|送|换|别人|你缺|你还|他缺|她缺|不缺|之前|刚才|为了|做|合成|烧|炼|燃料|谢谢|帮)/u.test(text)) return;
  const match=/(?:正愁|我愁|我还缺|我还差)([\p{Script=Han}]{1,10}?)的?来源(?:[，。！？、 ]|$)/u.exec(text);
  if (!match) return;
  const ingredient=match[1];
  if (needs.some(r=>zhName(r.item)===ingredient && r.carried<r.required)) return;
  const uses=new Set(sent.filter(e=>e.use?.ingredient===ingredient && now>=e.at && now-e.at<180_000).map(e=>e.use!.product));
  if (uses.size!==1) return;
  const stock=verified.find(r=>r.required>0 && r.carried>=r.required && uses.has(zhName(r.item)));
  if (stock) return zhName(stock.item)+'随身'+stock.carried+'，目标需'+stock.required+'。上次制作用途已满足，若有新用途请明确说明。';
}
