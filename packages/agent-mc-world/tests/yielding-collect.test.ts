import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { skillCollect } from '../core/skills-gather.ts';
import { Aborted } from '../core/skill-context.ts';
import type { SkillContext } from '../core/skill-context.ts';
import type { Bot } from 'mineflayer';

const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.11');
const def = registry.blocksByName.cobblestone;
function fixture() {
  const cells = [8, 10, 12, 16, 24, 32, 42].map(x=>new Vec3(x,64,0));
  let cancelled = false;
  const seen:number[] = [];
  const blockAt = (p:Vec3)=>{
    const solid = cells.some(x=>x.equals(p));
    const b = solid ? def : registry.blocksByName.air;
    return { name:b.name, type:b.id, stateId:b.defaultState, position:p, boundingBox:solid?'block':'empty',
      diggable:solid, shapes:solid?[[0,0,0,1,1,1]]:[], harvestTools:b.harvestTools };
  };
  const hit = vi.fn();
  const bot = {
    version:'1.21.11', registry, entity:{position:new Vec3(.5,64,.5),id:1,eyeHeight:1.62}, entities:{}, players:{},
    inventory:{ slots:Array(46).fill(null), items:()=>[], emptySlotCount:()=>36 },
    game:{dimension:'overworld',gameMode:'survival'}, world:{raycast:()=>null}, heldItem:null,
    findBlocks:vi.fn(({maxDistance}:{maxDistance:number})=>cells.filter(p=>p.x<=maxDistance)),
    canSeeBlock:(b:any)=>{ seen.push(b.position.x);return true; },
    blockAt, dig:hit, canDigBlock:()=>false
  } as unknown as Bot;
  const ctx = { aborted:()=>cancelled, diag:()=>{} } as unknown as SkillContext;
  return { bot, ctx, cells, seen, hit, cancel:()=>{cancelled=true;} };
}

describe('wide collection is not an admission barrier',()=>{
  it('admits before the wide scan and stops at the first safe source instead of testing the full radius', async()=>{
    const f=fixture();
    const op=skillCollect(f.bot,'cobblestone',64,f.ctx);
    const before=[...f.seen];
    await expect(op).rejects.toThrow(/木镐|工具/);
    expect(before).toEqual([]);
    expect(f.seen).toContain(8);
    expect(f.seen).not.toContain(42);
    expect(f.hit).not.toHaveBeenCalled();
  });
  it('respects protection before early exit and still reaches an exposed distant block', async()=>{
    const f=fixture();
    Object.assign(f.bot,{cortiBreakVerdict:(b:any)=>b.position.x<24?'protected':'allowed'});
    await expect(skillCollect(f.bot,'cobblestone',64,f.ctx)).rejects.toThrow(/木镐|工具/);
    expect(f.seen).toContain(24);
    expect(f.seen).not.toContain(42);
    expect(f.hit).not.toHaveBeenCalled();
  });
  it('honors cancellation between the local and wider passes', async()=>{
    const f=fixture();
    const op=skillCollect(f.bot,'cobblestone',64,f.ctx);
    f.cancel();
    await expect(op).rejects.toBeInstanceOf(Aborted);
    expect(f.seen).toEqual([]);
    expect(f.hit).not.toHaveBeenCalled();
  });
  it.each(['solid','slab','glass','unknown'] as const)('only full opaque cover rejects before testing a ray: %s',async mode=>{
    const f=fixture();
    const original=f.bot.blockAt.bind(f.bot);
    const old=f.bot.canSeeBlock;
    const target=new Vec3(0,57,0);
    f.cells.splice(0, f.cells.length, target);
    f.bot.findBlocks=({maxDistance})=>maxDistance!>=7?[target]:[];
    f.bot.blockAt=((p:Vec3)=>{
      if(!p.equals(new Vec3(0,58,0))) return original(p);
      if(mode==='unknown')return null;
      return {name:mode==='glass'?'glass':'stone',position:p,transparent:false,
        shapes:[[0,0,0,1,mode==='slab'?.5:1,1]]};
    }) as Bot['blockAt'];
    f.bot.canSeeBlock=vi.fn(old);
    const t=skillCollect(f.bot,'cobblestone',1,f.ctx);
    if(mode==='solid'){
      await expect(t).rejects.toMatchObject({code:'target-not-visible'});
      expect(f.bot.canSeeBlock).not.toHaveBeenCalled();
    }else{
      // Only the broad phase is under test. This fixture supplies the ray verdict.
      await expect(t).rejects.toThrow(/木镐|工具/);
      expect(f.bot.canSeeBlock).toHaveBeenCalled();
    }
    expect(f.hit).not.toHaveBeenCalled();
  });
  it('keeps looking past a hidden or changed index hit without disclosing it', async()=>{
    const f=fixture();
    const original=f.bot.blockAt.bind(f.bot);
    f.bot.blockAt=((p:Vec3)=>p.x===8 ? null : original(p)) as Bot['blockAt'];
    Object.assign(f.bot,{cortiBreakVerdict:(b:any)=>b.position.x<16?'protected':'allowed'});
    await expect(skillCollect(f.bot,'cobblestone',1,f.ctx)).rejects.toThrow(/木镐|工具/);
    expect(f.seen).not.toContain(8);
    expect(f.seen).toContain(16);
    expect(f.hit).not.toHaveBeenCalled();
  });
  it('allows a queued stop between the first band and the full search', async()=>{
    const f=fixture();
    Object.assign(f.bot,{cortiBreakVerdict:()=>{setImmediate(f.cancel);return 'protected';}});
    await expect(skillCollect(f.bot,'cobblestone',1,f.ctx)).rejects.toBeInstanceOf(Aborted);
    expect(f.seen).toContain(8);
    expect(f.seen).not.toContain(24);
    expect(f.hit).not.toHaveBeenCalled();
  });
  it.each(['dimension','body','move'] as const)('stops if %s changes across the scheduling boundary',async(source)=>{
    const f=fixture();
    const op=skillCollect(f.bot,'cobblestone',3,f.ctx);
    if(source==='dimension')Object.assign(f.bot.game,{dimension:'the_end'});
    else if(source==='body')Object.assign(f.bot,{entity:{...f.bot.entity}});
    else f.bot.entity.position.x+=7;
    await expect(op).rejects.toMatchObject({code:'navigation-location-changed'});
    expect(f.seen).toEqual([]);
    expect(f.hit).not.toHaveBeenCalled();
  });
});
