import type { TaskReport } from './executor.ts';

type Readback = {at:number; steps?:TaskReport['steps']};
const claim=/(?:钓(?:到|上来?|起)(?:了|来|[一1]|条|鱼|个)|\bI(?:'ve| have)? (?:just )?(?:caught|landed|reeled in) (?:a |one )?fish\b)/iu;
const context=/(?:上次|昨天|昨日|以前|前天|前几天|之前|假如|如果|希望|想要|争取|打算|等我|祝|听说|据说|他们|她们|[他她你]说|能不能|能否|怎么|要是|有没|会不会|要不|试试|[?？]|(?:未|没|不|想|能|要|等|差点|还差|快|怕|帮|才可以|试着).{0,6}钓|钓(?:到|上|起).{0,9}(?:吗|么|没|的话|再说|才算)|\b(?:before|yesterday|earlier|if|wish|hope|when|said|last time)\b)/iu;

/** An accepted rod cast is not loot. Only contradict a first-person report
 * when the current body's own, recent cast is pending or unsuccessful.
 * No persistent chat history or synthetic statements are involved. */
export function catchClaimIssue(text:string,casting:boolean,history:Iterable<Readback>,dimension:string,now:number) {
  if (!claim.test(text)) return;
  const line=text.normalize('NFKC').split(/[。!！;；\n]/u).find(part=>claim.test(part)&&!context.test(part)&&
    !/(?:你|他|她|大家|别人|队友|朋友|那位).{0,7}钓|[「“‘"'《]/u.test(part) &&
    /我|刚|这(?:一|次|回|竿)|^钓|\bi\b/iu.test(part));
  if (!line) return;
  const currentRod=/(?:这(?:一|一根)?[杆竿]|这一抛|\bthis cast\b)/iu.test(line);
  let confirmed=false, latest:number|undefined, latestOk=false;
  for (const r of history) {
    if (!(r.at<=now && now-r.at<=90_000)) continue;
    for(const step of r.steps??[]) {
      if (step.skill!=='fish'||step.observedEffect?.dimension!==dimension) continue;
      // skillFish returns ok only after local collection and stable inventory gain.
      if(step.outcome==='ok') confirmed=true;
      if(latest===undefined||r.at>=latest){latest=r.at;latestOk=step.outcome==='ok';}
    }
  }
  if (!casting && latest===undefined) return;
  if (currentRod ? !casting&&latestOk : confirmed) return;
  return {failed:true as const, text:'未发送。'+(casting?'这一竿还在进行中。':'最近这竿没有核实收获。')+
    '可以回同伴的话或说正在做的事，勿提前报喜或换频道复读。',
    data:{status:'noop',code:'FISHING_CATCH_UNVERIFIED',sent:false,terminal:true,retryable:false,goal_completed:false}};
}
