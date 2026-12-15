import { describe, expect, it } from 'vitest';
import { companionTurn, communicationFacts, visibleCompanions, type CompanionContext } from '../src/client/companion-turn.ts';

function frame(distance = 5) {
  const now = 1_800_000_000_000;
  const target = { id: 7, playerVerified:true, name: 'Alex', visible: true, kind: 'player', position: [0, distance, 0] };
  const route = { entities: [target, {...target,id:8,name:'Sam',position:[1,0,0]}], waiting: [], fighting: false };
  const guards = {nativePending:false};
  const decisionStability = { sampledAtMs:now, position:[0,0,0], route, guards };
  const req = { channel:'public', speaker:'Alex', messageId:'mid7', reply:{replyToMessageId:'mid7'},
    observedAt:now-10, expiresAt:now+10, text:'Sam, help me', intent:'help' };
  const facts = { performanceActivity:{mode:'idle',observedAt:now}, world:{key:'test:village'}, decisionStability, socialRequest:req };
  const ctx = { facts, allowedPeers:['Alex','Sam'], range:6, recent:[], now, canSpeak:true, canWalk:true } as unknown as CompanionContext;
  return {ctx, target, route, req, guards, decisionStability, facts};
}

describe('consent-scoped companion opportunities', () => {
  it('prioritizes the actual speaker over a nearer spectator, rechecking 3D range', () => {
    const {ctx,target} = frame(11.62);
    expect(companionTurn(ctx)).toMatchObject({kind:'approach',peer:'Alex'});
    expect(companionTurn({...ctx,canWalk:false})).toBeNull();
    target.position = [0,6,0];
    expect(companionTurn(ctx)).toEqual({kind:'reply',peer:'Alex',distance:6,replyToMessageId:'mid7'});
    expect(companionTurn({...ctx,canSpeak:false})?.kind).toBe('listen');
    expect(companionTurn({...ctx,allowedPeers:['Sam']})).toBeNull();
    target.visible=false;
    expect(companionTurn(ctx)).toBeNull();
  });
  it('does not offer a reply to an expired or unrelated turn', () => {
    const {ctx,req}=frame();
    req.expiresAt = ctx.now;
    expect(companionTurn(ctx)?.kind).not.toBe('reply');
    req.expiresAt++;
    req.reply.replyToMessageId='another';
    expect(companionTurn(ctx)?.kind).not.toBe('reply');
  });
  it('ignores unknown, stale, busy and ambiguous sightings', () => {
    const {ctx,guards,route,target,decisionStability,facts}=frame();
    for(const delta of [3501,-1]) expect(companionTurn({...ctx,now:ctx.now+delta})).toBeNull();
    guards.nativePending=true;
    expect(companionTurn(ctx)).toBeNull();
    guards.nativePending=false;
    route.fighting=true;
    expect(companionTurn(ctx)).toBeNull();
    route.fighting=false;
    target.playerVerified=false;
    expect(companionTurn(ctx)).toBeNull();
    target.playerVerified=true;
    target.kind='npc';
    expect(companionTurn(ctx)).toBeNull();
    target.kind='player';
    route.entities.push({...target,id:9});
    expect(companionTurn(ctx)).toBeNull();
    route.entities.pop();
    decisionStability.sampledAtMs-=3501;
    expect(companionTurn(ctx)).toBeNull();
    decisionStability.sampledAtMs=ctx.now;
    facts.world.key='';
    expect(companionTurn(ctx)).toBeNull();
  });
  it('never repeats a pending admission and leaves time for a genuine follow-up', () => {
    const {ctx,req}=frame();
    const record = {worldKey:'test:village',peer:'Alex',at:ctx.now-10,replyToMessageId:'mid7'};
    ctx.recent=[record];
    expect(companionTurn(ctx)?.kind).toBe('listen');
    req.messageId=req.reply.replyToMessageId='mid8';
    expect(companionTurn(ctx)?.kind).toBe('reply');
    ctx.facts.socialRequest=undefined;
    ctx.allowedPeers=['Alex'];
    expect(companionTurn(ctx)?.kind).toBe('listen');
    record.at=ctx.now-30000;
    expect(companionTurn(ctx)).toBeNull();
    record.at=ctx.now-600000;
    expect(companionTurn(ctx)?.kind).toBe('meet');
  });
});

describe('shared companion advice and legacy scene selection', () => {
  it('does not convert a withdrawal, a greeting or a busy frame to travel permission', () => {
    const { ctx, req, facts }=frame(10);
    req.text='不要过来了，取消约定';
    expect(companionTurn(ctx)).toBeNull();
    req.intent='address'; req.text='hello';
    expect(companionTurn(ctx)).toBeNull();
    req.intent='invite'; req.text='一起走吗';
    expect(companionTurn(ctx)?.kind).toBe('approach');
    facts.performanceActivity.mode='busy';
    expect(companionTurn(ctx)).toBeNull();
    facts.performanceActivity.mode='idle';
    facts.performanceActivity.observedAt-=3501;
    expect(companionTurn(ctx)).toBeNull();
    ctx.facts.performanceActivity=undefined;
    expect(companionTurn(ctx)).toBeNull();
  });
  it('never derives new contacts from stale visibility, a wildcard, or a silent period',()=>{
    const {ctx,facts}=frame();
    ctx.facts.socialRequest=undefined;
    ctx.facts.socialQuietUntil=ctx.now+1000;
    expect(companionTurn(ctx)).toBeNull();
    ctx.facts.socialQuietUntil=ctx.now;
    expect(companionTurn(ctx)?.kind).toBe('meet');
    facts.world.key='*';
    expect(visibleCompanions(ctx.facts,ctx.allowedPeers,ctx.now)).toEqual([]);
  });
  it('rejects an uncorrelated native player sample instead of borrowing the old camera',()=>{
    const {ctx}=frame();
    const sample={worldKey:'test:other',sampledAtMs:ctx.now,players:[{account:'Alex',position:[2,0,0] as const}]};
    ctx.facts.socialPeers=sample;
    expect(companionTurn(ctx)).toBeNull();
    sample.worldKey='test:village';sample.sampledAtMs--;
    expect(companionTurn(ctx)).toBeNull();
    sample.sampledAtMs++;
    expect(companionTurn(ctx)).toMatchObject({kind:'reply',peer:'Alex',distance:2});
  });
  it('retains one active invitation and original reply binding in the 220-character scene',()=>{
    const {ctx}=frame();
    const request=ctx.facts.socialRequest!;
    const id='038e8882-7600-42cb-8906-8bba66fbb28e';
    request.messageId=request.reply.replyToMessageId=id;
    const invitationId='03fb0206-c407-49e1-8e8d-28e252f3e3cc';
    request.invitation={invitationId,taskReceiptVersion:15};
    const facts={...ctx.facts,text:'',snapshotTypes:[],parts:[{key:'commitments',text:'existing'}]};
    const sample=communicationFacts(facts,ctx,true,ctx.now,'mymc');
    const scene=sample.parts!.filter(p=>p.key==='communication');
    expect(scene).toHaveLength(1);
    const short=scene[0].text.slice(0,220);
    for (const field of [id,invitationId,'mymc_chat','taskReceiptVersion":15']) expect(short).toContain(field);
    expect(short).not.toContain(request.text);
    expect(sample.parts).toContainEqual({key:'commitments',text:'existing'});
    expect(facts.parts).toHaveLength(1);
    expect(communicationFacts(facts,ctx,false,ctx.now,'mc').parts?.[0].text).not.toContain('mc_chat');
  });
});
