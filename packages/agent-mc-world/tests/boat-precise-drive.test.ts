import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach,expect,it,vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { parseSteps } from '../core/skills.ts';
import { skillRide } from '../core/skills-interact.ts';
import { trackBoatDeltaBase } from '../core/boat-delta.ts';

afterEach(()=>vi.useRealTimers());
it('keeps precise ride radius optional, bounded, and scoped to driving',()=>{
  for(const within of [.6,.7,2.5]){
    const call={skill:'ride',to:[8,64,0],within};
    expect(parseSteps([call])).toMatchObject({steps:[call]});
  }
  for(const within of [0,.59,2.51,'1',null,NaN]) expect(parseSteps([{skill:'ride',to:[1,2,3],within}])).toHaveProperty('error');
  expect(parseSteps([{skill:'ride',off:true,within:1}])).toHaveProperty('error');
  expect(parseSteps([{skill:'ride',target:'boat',within:1}])).toHaveProperty('error');
});

it.each([undefined,.7])('drives to the requested horizontal radius %s before declaring arrival',async within=>{
  vi.useFakeTimers();
  const h=methodHarness('1.21.11'),bot=h.bot as unknown as Bot;
  try{
    bot.physicsEnabled=false;
    const boat={id:12,name:'oak_boat',position:new Vec3(.55,63.56,.5),width:1.375,height:.5625};
    Object.assign(bot,{vehicle:boat});
    for(let x=-2;x<=8;x++)for(let z=-2;z<=2;z++)h.set(x,63,z,'water');
    const result=skillRide(bot,{skill:'ride',to:[8,64,0],within},{aborted:()=>false} as never);
    await vi.advanceTimersByTimeAsync(5000);
    const receipt=await result;
    const gap=8.5-boat.position.x;
    expect(gap).toBeLessThanOrEqual(within??2.5);
    expect(gap).toBeGreaterThan((within??2.5)-.31);
    expect(receipt.includes('相邻干岸候选')).toBe(within!==undefined);
  }finally{h.close();}
});

it('decodes late boat deltas against native history, across legs and after dismount, without touching other entities',()=>{
  const h=methodHarness('1.21.11'),bot=h.bot as unknown as Bot;
  try{
    bot.physicsEnabled=false;
    const req=createRequire(createRequire(import.meta.url).resolve('mineflayer'));
    const self=bot.entity;
    Object.assign(bot,{supportFeature:bot.registry.supportFeature});
    req('mineflayer/lib/plugins/entities.js')(bot);
    bot.entity=self;
    const hull={id:4,velocity:new Vec3(0,0,0),position:new Vec3(11.193657,63,0)} as Bot['entity'];
    bot.entities[4]=hull;
    const c=bot._client;
    const baseline=c.listenerCount('rel_entity_move');
    trackBoatDeltaBase(bot,hull);
    hull.position.x=12.093559;
    c.emit('rel_entity_move',{entityId:4,dX:3686,dY:0,dZ:0});
    expect(hull.position.x).toBeCloseTo(12.093559,5);
    trackBoatDeltaBase(bot,hull);
    hull.position.x+=.9;
    c.emit('entity_move_look',{entityId:4,dX:3687,dY:0,dZ:0,yaw:0,pitch:0});
    expect(hull.position.x).toBeCloseTo(12.9937,3);
    c.emit('sync_entity_position',{entityId:4,x:20,y:63,z:0,yaw:0,pitch:0,dx:0,dy:0,dz:0});
    hull.position.x=21;
    c.emit('rel_entity_move',{entityId:4,dX:4096,dY:0,dZ:0});
    expect(hull.position.x).toBe(21);
    bot.entities[4]={id:4,position:new Vec3(50,63,0)} as Bot['entity'];
    c.emit('rel_entity_move',{entityId:4,dX:4096,dY:0,dZ:0});
    expect(bot.entities[4].position.x).toBe(51);
    expect(c.listenerCount('rel_entity_move')).toBe(baseline+2);
    bot.emit('end','fixture');
    expect(c.listenerCount('rel_entity_move')).toBe(baseline);
  }finally{h.close();}
});
