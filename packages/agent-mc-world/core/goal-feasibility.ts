/** Host-neutral collaboration prerequisites. Never send an invitation from a read,
 * count a submission as acceptance, or rewrite/resolve the durable goal. */
export interface GoalRequirement {
  attempt: string;
  label: string;
  expiresAt: number;
  required: number;
  /** Verified participants. A head count alone may not satisfy the activity. */
  confirmed: number;
  /** Set false if the roster is sufficient but e.g. co-presence or check-in
   * is missing, invalid or stale. Omit for head-count-only integrations.
   * True never bypasses the required count or completes the goal. */
  participationReady?: boolean;
  /** Bound to this attempt, but too old to claim the requirement is still
   * current. Preserve the plan without proposing outreach or admission. */
  recheckOnly?: boolean;
  slots: readonly number[];
  invite: string;
  verify: string;
  busy?: boolean;
  /** An outstanding invitation may outlive the local direct-chat reply window. */
  waitingUntil?: number;
}
export type GoalPartner = { account: string; familiarity: number; directContact?: boolean; availableAt?: number };
export type GoalAdjustment = {
  phase: 'engaged'|'ready'|'invite'|'waiting'|'defer';
  partner?: string; shortfalls: number; cue: string;
};
type History = { attempts: Set<string>; sent: Map<string,number> };
const replyWindow = 75_000;
const retryWindow = 15 * 60_000;
const accountName = /^[A-Za-z0-9_]{3,16}$/u;

// This only recognizes explicit group arrivals. "I'm here", questions,
// quotations and conditional plans are useful even while assembly is pending.
export function claimsGroupArrival(text:string): boolean {
  if (!/(?:人齐|到齐|来齐|全到|都到了|到场了|all (?:here|arrived))/iu.test(text)) return false;
  for (const part of text.replace(/[“「『"][^”」』"\n]{0,250}[”」』"]/gu,'').split(/[，,。！!；;\n]/u)) {
    if (/[?？]|还没|如果|要是|等(?!级)|不知|是不是|听说|说过|以为|问|假如|只要|并非|别说|没说|没法说|不能说|不是|\b(?:if|when|until|whether|not)\b/iu.test(part)) continue;
    if (/(?:(?<!机器|稻草)人齐|(?:所有人|全部人|大家|全员|队员|队友|我们|大伙|队伍)(?:已经|已)?(?:都)?(?:到齐|来齐|全到|都到了|到场了))(?:了|啦|咯|喽|啊|呀|[~～\s])*(?:$|[、：:])/u.test(part)
      || /\b(?:we(?:'re| are)|everyone(?:'s| is)) all (?:here|arrived)\b/iu.test(part)) return true;
  }
  return false;
}

export class GoalFeasibility {
  private history = new Map<string,History>();
  private entry(key:string) {
    let row = this.history.get(key);
    if (!row) {
      if (this.history.size >= 16) this.history.delete(this.history.keys().next().value!);
      row = {attempts:new Set(),sent:new Map()};
      this.history.set(key,row);
    }
    return row;
  }
  shortfall(key:string, run:string) {
    if (!run) return;
    const seen=this.entry(key).attempts;
    if (seen.size<64) seen.add(run);
  }
  submitted(key:string, account:string, now:number) {
    if (!accountName.test(account)) return;
    const sent=this.entry(key).sent;
    if (sent.size>=32) sent.delete(sent.keys().next().value!);
    sent.set(account.toLowerCase(),now);
  }
  evaluate(key:string, need:GoalRequirement, online:readonly GoalPartner[], now:number):GoalAdjustment|undefined {
    if (!key || !need.attempt || !(now<need.expiresAt) || !Number.isSafeInteger(need.required)
      || need.required<2 || !Number.isSafeInteger(need.confirmed) || need.confirmed<0) return;
    const row=this.history.get(key);
    const shortfalls=row?.attempts.size??0;
    const head=need.label+' '+need.confirmed+'/'+need.required+(shortfalls?'，此前人数不足 '+shortfalls+' 场':'');
    if (need.busy) return {phase:'engaged',shortfalls,cue:head+'。先处理本场，结算再核。'};
    if (need.recheckOnly) return {phase:'defer',shortfalls,
      cue:need.label+'。目前条件待核，先推进不依赖组队的事。'+need.verify};
    if (need.confirmed>=need.required) {
      if (need.participationReady === false) {
        return {phase:'defer',shortfalls,cue:head+'。仅名单人数达标，未核实共同到场或参与资格。'+need.verify+
          ' 暂不重复邀请。保留约定，条件未变时先推进独立事项。'};
      }
      return {phase:'ready',shortfalls,cue:head+'。'+need.verify};
    }
    if (Number.isSafeInteger(need.waitingUntil) && now < need.waitingUntil!) {
      return {phase:'waiting',shortfalls,cue:head+'。已提交邀请，尚未确认。先推进独立目标，勿催问或抢先开场。'};
    }
    // Merely sharing a tab list can inflate familiarity. Never prompt cold
    // outreach when the roster knows there has been no personal interaction.
    const candidates=online.filter(p=>p.directContact!==false&&accountName.test(p.account)).sort((a,b)=>
      b.familiarity-a.familiarity || a.account.localeCompare(b.account,'en'));
    const recent=(p:GoalPartner,ms:number)=>now-(row?.sent.get(p.account.toLowerCase())??-Infinity)<ms;
    const waiting=candidates.find(p=>recent(p,replyWindow));
    const partner=candidates.find(p=>(p.availableAt??0)<=now&&!recent(p,retryWindow));
    if (waiting) return {phase:'waiting',shortfalls,partner:waiting.account,
      cue:head+'。已联系 '+waiting.account+'，未确认。勿催或原地等，先推进独立目标。'};
    if (partner) return {phase:'invite',shortfalls,partner:partner.account,
      cue:head+'。优先联系 '+partner.account+'：'+need.invite.replaceAll('{account}',partner.account)+'。未应邀就先做独立目标。'};
    if (candidates.some(p=>(p.availableAt??0)>now&&!recent(p,retryWindow)))
      return {phase:'defer',shortfalls,cue:head+'。联系冷却中，先做独立目标，勿重发或换渠道催问。'};
    return {phase:'defer',shortfalls,cue:head+'。暂无可邀人选，暂缓该路线，先做独立目标或补给。新队友出现再续。'};
  }
}
