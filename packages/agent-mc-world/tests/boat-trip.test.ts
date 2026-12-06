import { it, expect } from 'vitest';
import { MethodRunner, type MethodRun } from '../core/method-runner.ts';
import { prepareWorkRoutine } from '../core/work-routines.ts';

function nativeBlockAt(args: unknown) {
 const at = (args as Array<{x:number;y:number;z:number}>)[0];
 if (Array.isArray(at) || !at || ![at.x, at.y, at.z].every(Number.isFinite)) {
   throw new Error('坐标须为有限 Vec3 {x,y,z}');
 }
 return { name:at.y<64?'stone':'air', boundingBox:at.y<64?'block':'empty' };
}

async function trip(options:{occupied?:boolean;blocked?:boolean;ambiguous?:boolean;spawnName?:string;shoreUnknown?:boolean;pickup?:boolean;changed?:boolean;queue?:'now';dock?:boolean;docked?:boolean;airborne?:boolean;noLanding?:boolean}={}){
 let p={x:options.dock?5.5:.5,y:64,z:.5},vehicle:any=options.dock&&options.docked?{entityId:9,name:'oak_boat',position:{...p}}:null,count=options.dock?0:1,tick=0,generation=1,awaitingFooting=false,waits=0;
 const entities:any={},calls:any[]=[],queues:unknown[]=[];
 const state=()=>({sampledAt:new Date(++tick).toISOString(),connectionGeneration:generation,combatActive:false,
  snapshot:{position:{...p},dimension:'overworld',health:20,invSynced:true,inventory:[{name:'oak_boat',count}],vehicle:vehicle?structuredClone(vehicle):null},
  movement:{onGround:!vehicle&&!awaitingFooting,vehicleAttached:!!vehicle}});
 let finish!:(r:MethodRun)=>void;const ended=new Promise<MethodRun>(r=>finish=r);
 const runner=new MethodRunner({onFinish:finish,nativeMethods:['read','blockAt','waitForTicks'],call:async(method,args)=>{
  if(method==='state')return state();
  if(method==='mineflayer'){
   if(args.name==='read')return {value:{availability:{entities:true},entities:structuredClone(entities)}};
   if(args.name==='waitForTicks') {
    waits++;
    if (!options.noLanding) {awaitingFooting=false;p.y=64;}
    return {value:null};
   }
   const block=nativeBlockAt(args.args);return {value:options.shoreUnknown?null:block};
  }
  const step=(args.steps as any[])[0];calls.push(step);queues.push(args.queue);let done=true;
  if(step.skill==='use'){count--;entities[9]={id:9,name:options.spawnName??'boat',position:{x:1.5,y:64,z:.5},isValid:true};
   if(options.ambiguous)entities[10]={...entities[9],id:10};}
  else if(step.recover){done=!options.occupied;if(done){delete entities[9];if(options.pickup!==false)count++;}}
  else if(step.off){vehicle=null;}
  else if(step.to){done=!options.blocked;if(done){p={x:step.to[0]+.5,y:64,z:step.to[2]+.5};vehicle.position={...p};}if(options.changed)generation++;}
  else if(step.skill==='ride')vehicle={entityId:step.entityId,name:'boat',position:{...p}};
  else if(step.skill==='goto'){
   awaitingFooting=options.airborne===true;
   p={x:step.at[0]+.5,y:step.at[1]+(awaitingFooting?.34:0),z:step.at[2]+.5};
  }
  return{accepted:true,done,taskId:calls.length,state:state(),receipt:done?'native operation confirmed':'blocked'};
 }});
 const vessel=options.dock?{entityId:9,waypoints:[]}:{placeAt:[1,64,0],waypoints:[[5,64,0]]};
 runner.start(prepareWorkRoutine('boat_trip',{dimension:'overworld',item:'oak_boat',...vessel,shore:[6,64,0],recoverAtEnd:true,...(options.queue?{queue:options.queue}:{})}));
 return{end:await ended,calls,queues,waits:()=>waits,vehicle:()=>vehicle};
}
it('applies an explicit route handoff to only the first body group, then keeps native acknowledgement sequencing',async()=>{
 const r=await trip({queue:'now'});expect(r.end.result).toMatchObject({goalCompleted:true});
 expect(r.queues[0]).toBe('now');expect(r.queues.slice(1).every(q=>q===undefined)).toBe(true);
});
it('runs placement, identity-bound boarding, drive, landing and inventory-confirmed pickup in one script',async()=>{
 const r=await trip();expect(r.end.status).toBe('completed');
 expect(r.end.result).toMatchObject({goalCompleted:true,recovered:true,boatInventoryDelta:1,entityId:9});
 expect(r.calls).toEqual([{skill:'use',item:'oak_boat',at:[1,64,0]},{skill:'ride',target:'boat',entityId:9},
  {skill:'ride',target:'boat',entityId:9,to:[5,64,0],within:.7},{skill:'ride',off:true,keepBoat:true},
  {skill:'goto',at:[6,64,0],dimension:'overworld',exact:true,walkOnly:true},
  {skill:'ride',target:'boat',entityId:9,recover:true}]);
});
it.each(['blocked','shoreUnknown','changed'] as const)('keeps the boat attached after %s and never starts recovery',async key=>{
 const r=await trip({[key]:true});expect(r.end.result).toMatchObject({goalCompleted:false});
 expect(r.calls.some(c=>c.off||c.recover)).toBe(false);expect(r.vehicle()).not.toBeNull();
});
it('does not choose an arbitrary boat when placement identity is ambiguous',async()=>{
 const r=await trip({ambiguous:true});expect(r.end.result).toMatchObject({goalCompleted:false,reason:'new_boat_unconfirmed_do_not_repeat_placement'});
 expect(r.calls).toHaveLength(1);
});
it.each(['chest_boat','spruce_boat'])('does not adopt a nearby %s as the newly placed oak boat',async spawnName=>{
 const r=await trip({spawnName});expect(r.end.result).toMatchObject({goalCompleted:false,reason:'new_boat_unconfirmed_do_not_repeat_placement'});
 expect(r.calls).toHaveLength(1);
});
it('cannot report a successful trip when the empty boat disappeared but the item did not arrive',async()=>{
 const r=await trip({pickup:false});
 expect(r.end.result).toMatchObject({goalCompleted:false,shoreReached:true,recovered:false,reason:'boat_pickup_unconfirmed'});
 expect(r.calls.at(-1).recover).toBe(true);
});
it('docks the current boat and recovers it immediately, without another sailing segment',async()=>{
 const r=await trip({dock:true,docked:true});
 expect(r.end.result).toMatchObject({goalCompleted:true,shoreReached:true,recovered:true,boatInventoryDelta:1});
 expect(r.calls).toEqual([{skill:'ride',off:true,keepBoat:true},
  {skill:'goto',at:[6,64,0],dimension:'overworld',exact:true,walkOnly:true},
  {skill:'ride',target:'boat',entityId:9,recover:true}]);
});
it('cannot use the docking-only routine to board a different empty boat',async()=>{
 const r=await trip({dock:true});
 expect(r.end.result).toMatchObject({goalCompleted:false,reason:'docking_requires_current_boat_and_shore'});
 expect(r.calls).toEqual([]);
});
it.each([false,true])('waits for a real landing after an in-air exact goto, timeout=%s',async noLanding=>{
 const r=await trip({airborne:true,noLanding});
 expect(r.end.result).toMatchObject(noLanding
   ? {goalCompleted:false,reason:'shore_arrival_unconfirmed'}
   : {goalCompleted:true,shoreReached:true,recovered:true,boatInventoryDelta:1});
 expect(r.waits()).toBe(noLanding?5:1);
 expect(r.calls.some(step=>step.recover)).toBe(!noLanding);
});
it('stops on occupied recovery instead of issuing an unrelated pickup',async()=>{
 const r=await trip({occupied:true});expect(r.end.result).toMatchObject({goalCompleted:false,reason:'boat_recovery_blocked'});
 expect(r.calls.at(-1).recover).toBe(true);
});
it('requires an unambiguous starting boat and a real boat item',()=>{
 const base={dimension:'overworld',item:'oak_boat',waypoints:[[5,64,0]]};
 expect(()=>prepareWorkRoutine('boat_trip',base)).toThrow();
 expect(()=>prepareWorkRoutine('boat_trip',{...base,placeAt:[0,64,0],entityId:9})).toThrow();
 expect(()=>prepareWorkRoutine('boat_trip',{...base,entityId:9,item:'oak_chest_boat'})).toThrow();
});
it.each(['receipt','step','unrelated','read-failure'])('handles %s evidence while placing a spruce boat', async source => {
 let p = { x: .5, y: 64, z: .5 }, vehicle: any = null, count = 1, tick = 0;
 const calls: any[] = [];
 const state = () => ({ sampledAt: new Date(++tick).toISOString(), connectionGeneration: 1, combatActive: false,
   snapshot: { position: { ...p }, dimension: 'overworld', health: 20, invSynced: true, inventory: [{ name: 'spruce_boat', count }], vehicle: vehicle ? structuredClone(vehicle) : null },
   movement: { onGround: !vehicle, vehicleAttached: !!vehicle } });
 let finish!: (r: MethodRun) => void; const ended = new Promise<MethodRun>(r => finish = r);
 const runner = new MethodRunner({ onFinish: finish, nativeMethods: ['read', 'blockAt'], call: async (method, args) => {
   if (method === 'state') return state();
   if (method === 'mineflayer') {
     if (args.name === 'read') throw new Error(source === 'read-failure' ? 'scope revoked' : 'JSON数据超过24000字符');
     return { value: nativeBlockAt(args.args) };
   }
   const step = (args.steps as any[])[0]; calls.push(step);
   let receipt = 'native operation confirmed', steps: object[] = [];
   if (step.skill === 'use') {
     count--;
     const placed = '云杉船使用后读到新船在 (1, 64, 0),entityId=1728436;包里 1 → 0 条';
     if (source === 'receipt') receipt = placed;
     if (source === 'step') steps = [{ skill: 'use', outcome: 'ok', detail: { text: placed } }];
     if (source === 'unrelated') receipt = '附近有实体 entityId=1728436;未确认这是刚放的船';
   }
   else if (step.off) { vehicle = null; }
   else if (step.to) { p = { x: step.to[0] + .5, y: 64, z: step.to[2] + .5 }; vehicle.position = { ...p }; }
   else if (step.skill === 'ride') { vehicle = { entityId: step.entityId, name: 'spruce_boat', position: { ...p } }; }
   else if (step.skill === 'goto') { p = { x: step.at[0] + .5, y: step.at[1], z: step.at[2] + .5 }; }
   return { accepted: true, done: true, taskId: calls.length, state: state(), receipt, steps };
 } });
 runner.start(prepareWorkRoutine('boat_trip', { dimension: 'overworld', item: 'spruce_boat', placeAt: [1, 64, 0], waypoints: [[5, 64, 0]], shore: [6, 64, 0], recoverAtEnd: false }));
 const end = await ended;
 if (source === 'read-failure') {
   expect(end.status).toBe('failed');
   expect(end.error).toContain('scope revoked');
   expect(calls).toHaveLength(0);
   return;
 }
 expect(end.status).toBe('completed');
 if (source === 'unrelated') {
   expect(end.result).toMatchObject({ goalCompleted: false, reason: 'new_boat_unconfirmed_do_not_repeat_placement' });
   expect(calls).toHaveLength(1);
 } else expect(end.result).toMatchObject({ goalCompleted: true, entityId: 1728436 });
});
