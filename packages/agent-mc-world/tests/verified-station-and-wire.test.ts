import { expect, test } from 'vitest';
import type { Bot } from 'mineflayer';
import { recordStationGain, stationInBag, skillCraft } from '../core/skills-craft.ts';
import { parseSteps } from '../core/skills.ts';
import { materialCollides, matchPlacedMaterialName } from '../core/placement.ts';

function sample() {
  const stock=[{name:'anvil',count:1,type:1}];
  const bot={game:{dimension:'overworld'},inventory:{items:()=>stock},registry:{
    blocksByName:{redstone_wire:{boundingBox:'empty'}}, itemsByName:{anvil:{id:1,name:'anvil'}},
  }} as unknown as Bot;
  return {bot,stock};
}
function craft(raw:object) {
  const p=parseSteps([{skill:'craft',item:'anvil',...raw}]);
  if(!('steps' in p)||p.steps[0]?.skill!=='craft')throw Error('parse');
  return p.steps[0];
}
test('a confirmed station is not silently crafted twice by a repeated default request',async()=>{
  const {bot}=sample();
  expect(stationInBag(bot,'anvil')).toBeNull();
  recordStationGain(bot,'anvil',1);
  expect(stationInBag(bot,'anvil')).toContain('material="anvil"');
  await expect(skillCraft(bot,craft({}),{} as never)).rejects.toThrow(/count:1/);
  expect(craft({count:1}).implicitSingle).toBeUndefined();
  expect(craft({count:2}).implicitSingle).toBeUndefined();
  expect(stationInBag(sample().bot,'anvil')).toBeNull();
});
test('station evidence expires on use, timeout and dimension changes',()=>{
  const {bot,stock}=sample();
  recordStationGain(bot,'anvil',1,1);
  expect(stationInBag(bot,'anvil',90001)).toBeNull();
  recordStationGain(bot,'anvil',1,1);
  stock[0]!.count=0;
  expect(stationInBag(bot,'anvil',2)).toBeNull();
  stock[0]!.count=1;
  expect(stationInBag(bot,'anvil',3)).toBeNull();
  recordStationGain(bot,'anvil',1,5);
  Object.assign(bot.game,{dimension:'the_nether'});
  expect(stationInBag(bot,'anvil',6)).toBeNull();
});
test('wire in a blueprint and dust in inventory resolve to the same non-solid placement',()=>{
  const {bot}=sample();
  for(const location of [{anchors:[[1,2,3]]},{on:[{at:[1,1,3],face:'up'}]}]) {
    const p=parseSteps([{skill:'build',material:'minecraft:redstone_wire',...location}]);
    expect(p).toMatchObject({steps:[{material:'redstone'}]});
  }
  expect(materialCollides(bot,'redstone')).toBe(false);
  expect(matchPlacedMaterialName(bot,'redstone','redstone_wire')).toBe(true);
});
