import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { placementJudgmentIssue } from '../core/goal-placement.ts';
import { MinecraftWorld } from '../core/world.ts';

const placed = {
  do: '找入口安全空位，放一块告示牌写上营地名称和欢迎的话',
  judgment: '现场看到自己新放的告示牌', state: 'pending', verify: null,
};
const claim = '新立的圆石路标在（2，64，0）和 (2,65,0)';
function scene(name = 'cobblestone', lines?: string[], blocked = false) {
  const registry = { blocksByName: { torch:{}, chest:{}, oak_sign:{}, cobblestone:{}, furnace:{} } };
  const entity = lines && { value: Object.fromEntries([0,1,2,3].map(i =>
    ['Text'+(i+1), { type: 'string', value: JSON.stringify({text:lines[i]??''}) }])) };
  return {
    registry, entity: {position:new Vec3(.5,64,.5), height:1.8},
    blockAt(p: Vec3) {
      const material = p.x===2 && p.z===0 ? name : blocked && p.x===1 ? 'stone' : 'air';
      return {position:p, name:material, entity:material===name?entity:undefined,
        boundingBox:material==='air'?'empty':'block', shapes:material==='air'?[]:[[0,0,0,1,1,1]]};
    },
  } as unknown as Bot;
}

it('cannot turn a marker or a claim of writing into an installed sign at the world boundary', () => {
  const goal = { slot:1,text:'立块欢迎牌', kind:null, blueprint:null, plan:{steps:[{...placed}]} };
  const world = Object.assign(Object.create(MinecraftWorld.prototype), {
    bridge: { bot:scene(),invSynced:true }, blueprints:{list:()=>[]}, goalTable:()=>({list:[goal]}),
  });
  for (const judgment of [claim,'已写好告示牌 [2,64,0]']) {
    expect(world.setGoal({milestone:{slot:1,step:1,judgment}})).toMatch(/验收未通过.*告示牌.*cobblestone.*use/);
    expect(goal.plan.steps[0].state).toBe('pending');
  }
});

it('checks explicit text on received signs without quoting contents or treating missing data as a blank face', () => {
  expect(placementJudgmentIssue(scene('oak_sign'),placed,claim)).toContain('未收到');
  expect(placementJudgmentIssue(scene('oak_sign',['  ']),placed,claim)).toContain('未收到');
  for (const name of ['oak_sign','spruce_wall_sign','birch_wall_hanging_sign']) {
    expect(placementJudgmentIssue(scene(name,['Private']),placed,'已写好 [2,64,0]')).toBeUndefined();
  }
  const plain = {...placed,do:'放置一个告示牌'};
  expect(placementJudgmentIssue(scene('oak_sign'),plain,claim)).toBeUndefined();
  expect(placementJudgmentIssue(scene('oak_sign',['Private']),placed,'已完成')).toContain('成品方块坐标');
});

it('limits the check to observed cells, the named output and explicit acceptance location', () => {
  const blocked = placementJudgmentIssue(scene('diamond_ore',[],true),placed,claim);
  expect(blocked).toContain('不可见');
  expect(blocked).not.toContain('diamond_ore');
  const other = {...placed,do:'安装 oak_sign',judgment:'核实 oak_sign 在 [2,64,0]'};
  expect(placementJudgmentIssue(scene('spruce_sign'),other,claim)).toContain('要求oak_sign');
  expect(placementJudgmentIssue(scene('oak_wall_sign'),other,'放在[2,65,0]')).toBeTruthy();
  expect(placementJudgmentIssue(scene('oak_wall_sign'),other,'放在[2,64,0]')).toBeUndefined();
  const station = {...placed,do:'放置 crafting_table',judgment:'确认 crafting_table 已落地'};
  const bot=scene('furnace');
  Object.assign(bot.registry.blocksByName,{crafting_table:{}});
  expect(placementJudgmentIssue(bot,station,claim)).toMatch(/crafting_table.*furnace/);
});

it('leaves alternatives, directions, storage, unrelated steps, mechanical probes and recorded judgments alone', () => {
  for(const step of [
    {...placed,do:'路口放告示牌或石柱'},
    {...placed,do:'确认告示牌旁的通道是否畅通'},
    {...placed,do:'把箱子放在告示牌旁边',judgment:'告示牌旁有箱子'},
    {...placed,do:'打开箱子放进 oak_sign',judgment:'箱内有 oak_sign'},
    {...placed,do:'放置一块圆石做路标',judgment:'看见自己立的路标'},
    {...placed,do:'取回别人放置的告示牌'},
    {...placed,verify:[{source:'block'}]},
    {...placed,state:'judged'},
  ]) expect(placementJudgmentIssue(scene(),step,claim),step.do).toBeUndefined();
});
