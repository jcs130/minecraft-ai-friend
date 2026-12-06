import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { boatContinuation, floatingBoatUnderfoot, groundedBoatHulls } from '../core/boat-entities.ts';
import { describeSkill } from '../core/receipt.ts';
import { methodHarness } from './method-harness.ts';
import { goals, gotoGoal, stallBlocked, unwedgeBody } from '../core/travel.ts';

function fixture() {
  const hull = { id: 17, name: 'oak_boat', position: new Vec3(.5,62.6,.5), height: .5625, width: 1.375, isValid: true };
  const entity = { position: hull.position.offset(0,hull.height,0), onGround: true };
  const bank = new Vec3(1.5,64,.5);
  const overrides = new Map<string,string>();
  const controls: string[] = [];
  const lookAt = vi.fn(async () => {});
  const raw = {
    entity, entities: {17:hull}, game: {dimension:'overworld'}, pathfinder: {goal:null}, lookAt,
    blockAt(p: Vec3) {
      const {x,y,z} = p.floored();
      const name = overrides.get([x,y,z].join(',')) ?? (x===1 && z===0 && y===63 ? 'oak_planks' : y===62 ? 'water' : 'air');
      if (name === 'unknown') return null;
      return {name, boundingBox:name==='water'||name==='air'?'empty':'block', shapes:[[0,0,0,1,1,1]]};
    },
    setControlState(k:string,v:boolean) { controls.push(k+'='+v); if (k==='forward' && v) entity.position=bank.clone(); },
  };
  return {bot:raw as unknown as Bot, raw, controls, entity, hull, overrides, bank, ctx:{aborted:()=>false}};
}

describe('dismounted feet still supported by a floating hull', () => {
  it('crosses to a verified dry plank without classifying floating boats as land obstacles', async () => {
    const h=fixture();
    expect(floatingBoatUnderfoot(h.bot)?.entity.id).toBe(17);
    expect(groundedBoatHulls(h.bot,h.entity.position,3)).toEqual([]);
    expect(await unwedgeBody(h.bot,h.ctx)).toBe(1);
    expect(h.controls).toEqual(['jump=true','forward=true','jump=false','forward=false']);
    expect(floatingBoatUnderfoot(h.bot)).toBeUndefined();
  });
  it.each([['0,66,0','stone'], ['1,65,0','unknown'], ['1,63,0','magma_block'], ['1,63,0','water'], ['1,63,0','air']])('does not move through unsafe or unloaded %s %s',async (key,name)=>{
    const h=fixture(); h.overrides.set(key,name);
    expect(await unwedgeBody(h.bot,h.ctx)).toBe(0);
    expect(h.controls).toEqual([]);
  });
  it('does not step when already remounted or airborne',()=>{
    const h=fixture();
    h.entity.onGround=false;
    expect(floatingBoatUnderfoot(h.bot)).toBeUndefined();
    h.entity.onGround=true; Object.assign(h.bot,{vehicle:h.hull});
    expect(floatingBoatUnderfoot(h.bot)).toBeUndefined();
  });
  it('rechecks hull position after turning',async ()=>{
    const h=fixture(); h.raw.lookAt.mockImplementation(async()=>{h.hull.position.x+=.7;});
    expect(await unwedgeBody(h.bot,h.ctx)).toBe(0);
    expect(h.controls).toEqual([]);
  });
  it('abandons the old landing when the world changes while turning',async ()=>{
    const h=fixture(); h.raw.lookAt.mockImplementation(async()=>{h.raw.game.dimension='the_nether';});
    await expect(unwedgeBody(h.bot,h.ctx)).rejects.toThrow();
    expect(h.controls).toEqual([]);
  });
  it('releases its keys on interruption',async ()=>{
    const h=fixture();
    await expect(unwedgeBody(h.bot,{aborted:()=>h.controls.includes('forward=true')})).rejects.toThrow();
    expect(h.controls.slice(-2)).toEqual(['jump=false','forward=false']);
  });
  it('does not count horizontal drift as dry arrival',async ()=>{
    const h=fixture(); h.bank.y=63;
    expect(await unwedgeBody(h.bot,h.ctx)).toBe(0);
  });
  it('names the actual floating support and distinguishes recovery from boarding',()=>{
    const h=fixture();
    const message=stallBlocked(h.bot,{best:2,now:2,at:{x:0,y:63,z:0},ms:10000,metric:'水平',gate:'idle',wedged:true,leg:null},0).message;
    expect(message).toContain('浮船顶部(entityId=17)');
    expect(message).not.toContain('"recover":true');
    expect(describeSkill({skill:'ride',target:'boat',entityId:17,recover:true})).toContain('回收指定空船 #17');
    expect(describeSkill({skill:'ride',target:'boat',entityId:17})).toContain('骑上');
    expect(boatContinuation('oak_boat',17,false)).toContain('脚到船心≤4.5格');
  });
});
it('uses the real Java physics integrator on an observed hull after an airborne correction tick', async () => {
  vi.useFakeTimers();
  const h=methodHarness('1.21.11');
  const bot=h.bot as unknown as Bot;
  const original=h.bot.physics.simulatePlayer;
  try {
    for(let x=-3;x<=2;x++)for(let z=-2;z<=2;z++) {
      h.set(x,62,z,'water'); h.set(x,63,z,'air');
    }
    h.set(1,63,0,'jungle_planks'); h.set(2,63,0,'crafting_table');
    const hull={id:17,name:'oak_boat',position:new Vec3(.112,62.52326431,.334),height:.5625,width:1.375,isValid:true};
    h.bot.entities[17]=hull as never;
    h.bot.entity.position.set(.112,63.007,.334);
    h.bot.entity.onGround=false; h.bot.entity.velocity.y=-.155;
    bot.lookAt=async p=>{const d=p.minus(bot.entity.position);bot.entity.yaw=Math.atan2(-d.x,-d.z);};
    // Native correction returns the feet to the actual deck once. No simulated
    // grounded flag and no synthetic displacement after that correction.
    const correct=setTimeout(()=>{
      h.bot.entity.position.set(.112,hull.position.y+hull.height,.334);
      h.bot.entity.velocity.set(0,-.0784,0);
    },65);
    const moving=gotoGoal(bot,new goals.GoalBlock(1,64,0),{aborted:()=>false} as Parameters<typeof gotoGoal>[2]);
    await vi.advanceTimersByTimeAsync(1600);
    await moving;
    clearTimeout(correct);
    expect(h.bot.entity.onGround).toBe(true);
    expect(h.bot.entity.position.floored().toArray()).toEqual([1,64,0]);
    expect(h.bot.physics.simulatePlayer).toBe(original);
    expect(Object.values(h.keys).some(Boolean)).toBe(false);
  } finally { h.close(); vi.useRealTimers(); }
});
