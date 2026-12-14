import { describe, expect, it } from 'vitest';
import { companionTurn, type CompanionContext } from '../src/client/companion-turn.ts';

function frame(distance = 5) {
  const now = 1_800_000_000_000;
  const target = { id: 7, name: 'Alex', visible: true, kind: 'player', position: [0, distance, 0] };
  const route = { entities: [target, {...target,id:8,name:'Sam',position:[1,0,0]}], waiting: [], fighting: false };
  const guards = {nativePending:false};
  const decisionStability = { sampledAtMs:now, position:[0,0,0], route, guards };
  const req = { channel:'public', speaker:'Alex', messageId:'mid7', reply:{replyToMessageId:'mid7'},
    observedAt:now-10, expiresAt:now+10, text:'Sam, help me', intent:'help' };
  const facts = { world:{key:'test:village'}, decisionStability, socialRequest:req };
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
