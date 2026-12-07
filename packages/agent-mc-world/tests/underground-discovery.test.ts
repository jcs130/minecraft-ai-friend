import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { configureObservationPolicy } from '../core/perception-sight.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { skillExcavate, skillTunnel } from '../core/skills-dig.ts';
import type { SkillCall } from '../core/skills.ts';
import { UndergroundDiscoveryTracker, visibleUndergroundDiscoveries } from '../core/underground-discovery.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const blockedTravel = vi.hoisted(() => new WeakSet<Bot>());
vi.mock('../core/travel.ts', async original => ({
  ...await original<typeof import('../core/travel.ts')>(),
  gotoGoal: async (bot: Bot, goal: { x: number; y: number; z: number }) => {
    if (blockedTravel.has(bot)) throw new Error('no path');
    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
  },
}));

function rig() {
  const harness = methodHarness('1.21.1');
  const bot = harness.bot as unknown as Bot;
  const { set } = harness;
  const stand = (x: number) => {
    set(x, 60, 0, 'air');
    set(x, 61, 0, 'air');
    bot.entity.position = new Vec3(x + 0.5, 60, 0.5);
  };
  const passage = (x: number, z: number, ground = 'air') => {
    set(x, 60, z, ground);
    set(x, 61, z, 'air');
  };
  const pick = { name: 'stone_pickaxe', count: 1, type: bot.registry.itemsByName.stone_pickaxe.id };
  const ctx: SkillContext = { aborted: () => false, escape: { active: false }, noLight: true };
  Object.assign(bot.inventory, { items: () => [pick] });
  Object.assign(bot, {
    canDigBlock: () => true,
    digTime: () => 40,
    equip: async () => { bot.heldItem = pick as never; },
    dig: async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
      const { x, y, z } = block.position;
      set(x, y, z, 'air');
    },
  });
  harness.bot.physicsEnabled = false;
  stand(0);
  return { ...harness, bot, stand, passage, ctx };
}

it('reports a visible widened opening without inferring that it is natural or safe', () => {
  const r = rig();
  try {
    for (const z of [1, 2, 3]) r.passage(0, z);
    r.passage(1, 2);
    r.passage(1, 3);
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([{
      kind: 'opening',
      at: { x: 0, y: 60, z: 1 },
      observedFrom: { x: 0, y: 60, z: 0 },
      evidence: [
        { at: { x: 0, y: 60, z: 1 }, name: 'air' },
        { at: { x: 0, y: 60, z: 3 }, name: 'air' },
        { at: { x: 1, y: 60, z: 3 }, name: 'air' },
      ],
    }]);
  } finally {
    r.close();
  }
});

it('distinguishes visible rails with a wood support from a torch or an ordinary narrow tunnel', () => {
  const r = rig();
  try {
    r.passage(0, 1, 'rail');
    r.passage(0, 2, 'rail');
    r.passage(0, 3);
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([]);
    r.set(0, 62, 2, 'oak_planks');
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([expect.objectContaining({
      kind: 'possible-mineshaft',
      evidence: [
        { at: { x: 0, y: 60, z: 1 }, name: 'rail' },
        { at: { x: 0, y: 60, z: 2 }, name: 'rail' },
        { at: { x: 0, y: 62, z: 2 }, name: 'oak_planks' },
      ],
    })]);
    r.passage(0, 2, 'torch');
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([]);
  } finally {
    r.close();
  }
});

it('does not see caves through solid walls, at diagonal corners, or across unloaded cells', () => {
  const r = rig();
  try {
    configureObservationPolicy(r.bot, () => ({ mineralVision: true }));
    r.passage(1, 1, 'rail');
    r.passage(1, 2, 'rail');
    r.passage(1, 3);
    r.passage(0, 3);
    r.set(1, 62, 2, 'oak_planks');
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([]);
    r.passage(0, 1);
    r.passage(0, 2);
    const loaded = r.bot.blockAt;
    r.bot.blockAt = (at, extra) => at.z === 2 ? null : loaded(at, extra);
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([]);
  } finally {
    r.close();
  }
});

it('keeps recent announcements separate for actual worlds on the same connection', () => {
  const r = rig();
  const stopIdentity = installWorldIdentity(r.bot);
  try {
    for (const z of [1, 2, 3]) r.passage(0, z);
    r.passage(1, 2);
    r.passage(1, 3);
    const findFromAnotherCell = () => {
      r.stand(-1);
      const tracker = new UndergroundDiscoveryTracker(r.bot);
      r.stand(0);
      tracker.sample();
      return tracker.receiptNote();
    };
    expect(findFromAnotherCell()).toContain('minecraft:overworld (0, 60, 1)');
    expect(findFromAnotherCell()).toBeNull();
    r.bot._client.emit('respawn', { worldState: { name: 'minecraft:world_new' } });
    expect(findFromAnotherCell()).toContain('minecraft:world_new (0, 60, 1)');
  } finally {
    stopIdentity();
    r.close();
  }
});

it('carries a passed side opening in the terminal tunnel receipt without interrupting the route', async () => {
  const r = rig();
  try {
    for (const z of [1, 2, 3]) r.passage(2, z);
    r.passage(3, 2);
    r.passage(3, 3);
    const receipt = await skillTunnel(r.bot, { skill: 'tunnel', at: [7, 60, 0], until: [] }, r.ctx);
    expect(receipt).toContain('通道挖了 7/7 步');
    expect(receipt).toContain('挖通了');
    expect(receipt).toContain('沿途线索 minecraft:overworld (2, 60, 1)');
    expect(receipt).toContain('来源和通行未核实，请保留原结构');
    expect(receipt).toContain('mc_observe {"mode":"sites","sites":[[2,60,1]]}');
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([]);
  } finally {
    r.close();
  }
});

it('reports a visible widening below the lip and ignores an isolated hole', () => {
  const r = rig();
  try {
    for (const z of [1, 2]) {
      r.passage(0, z);
      r.set(0, 59, z, 'cave_air');
      r.set(0, 58, z, 'cave_air');
    }
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([]);
    for (const z of [1, 2]) {
      r.passage(1, z);
      r.set(1, 59, z, 'cave_air');
      r.set(1, 58, z, 'cave_air');
    }
    expect(visibleUndergroundDiscoveries(r.bot)).toEqual([expect.objectContaining({
      at: { x: 0, y: 60, z: 1 }, kind: 'opening', drop: true,
      evidence: expect.arrayContaining([{ at: { x: 1, y: 58, z: 2 }, name: 'cave_air' }]),
    })]);
  } finally {
    r.close();
  }
});

it('includes an opening in an actual excavation receipt but does not report it in the preview', async () => {
  const r = rig();
  try {
    for (const z of [2, 3]) {
      r.passage(0, z);
      r.passage(1, z);
    }
    const call: Extract<SkillCall, { skill: 'excavate' }> = { skill: 'excavate', shape: 'box', anchors: [[0, 60, 1], [0, 61, 1]] };
    const preview = await skillExcavate(r.bot, { ...call, dryRun: true }, r.ctx);
    expect(preview).not.toContain('沿途线索');
    const receipt = await skillExcavate(r.bot, call, r.ctx);
    expect(receipt).toContain('挖开了 2/2 块');
    expect(receipt).toContain('沿途线索 minecraft:overworld (0, 60, 1)');
  } finally {
    r.close();
  }
});

it('does not announce a new opening when the current excavation itself created its interior', async () => {
  const r = rig();
  try {
    const receipt = await skillExcavate(r.bot, { skill: 'excavate', shape: 'box', anchors: [[0, 60, 1], [1, 61, 3]] }, r.ctx);
    expect(receipt).toContain('挖开了 12/12 块');
    expect(receipt).not.toContain('沿途线索');
    expect(visibleUndergroundDiscoveries(r.bot)).not.toEqual([]);
  } finally {
    r.close();
  }
});

it('keeps a freshly exposed opening in the blocked step detail if walking there fails', async () => {
  const r = rig();
  try {
    for (const z of [2, 3]) {
      r.passage(0, z);
      r.passage(1, z);
    }
    blockedTravel.add(r.bot);
    const outcome = skillTunnel(r.bot, { skill: 'tunnel', at: [0, 60, 4], until: [] }, r.ctx);
    await expect(outcome).rejects.toMatchObject({
      message: expect.stringMatching(/^沿途线索 minecraft:overworld \(0, 60, 1\)[^\n]{1,80}\n[^\n]*挖开了却走不过去/u),
      scene: expect.arrayContaining([expect.stringContaining('通道挖了 0/4 步')]),
    });
    expect(r.bot.entity.position.z).toBe(0.5);
  } finally {
    r.close();
  }
});

it('reports an already visible drop once when it is the unsupported next footing', async () => {
  const r = rig();
  try {
    for (const x of [0, 1]) {
      for (const z of [1, 2]) {
        r.passage(x, z);
        r.set(x, 59, z, 'cave_air');
        r.set(x, 58, z, 'cave_air');
      }
    }
    const call = { skill: 'tunnel', at: [0, 60, 4], until: [] } satisfies Extract<SkillCall, { skill: 'tunnel' }>;
    const first = skillTunnel(r.bot, call, r.ctx);
    await expect(first).rejects.toMatchObject({ message: expect.stringMatching(/^沿途线索[^\n]{1,100}入口下有可见落差。\n[^\n]*脚下悬空/u) });
    const repeat = skillTunnel(r.bot, call, r.ctx);
    await expect(repeat).rejects.toMatchObject({ message: expect.not.stringContaining('沿途线索') });
  } finally {
    r.close();
  }
});
