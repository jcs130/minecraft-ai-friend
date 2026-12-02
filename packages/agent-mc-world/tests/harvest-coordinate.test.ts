import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { describe, expect, it } from 'vitest';
import { collectVisible, skillCollect } from '../core/skills-gather.ts';
import { cropAgeAt } from '../core/terrain.ts';
import { diagText } from '../core/travel.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = req('prismarine-registry')('1.20.6');
const Block = req('prismarine-block')(registry);

describe('exact crop cells at the Mineflayer boundary', () => {
  it.each([false, true])('accepts plain crop coordinates and checks past the first block for walls (%s)', blocked => {
    const at = {x:-8,y:64,z:13};
    const wheat = {name:'wheat',boundingBox:'empty',position:new Vec3(at.x,at.y,at.z),getProperties:()=>({age:'7'})};
    const bot = {
      entity:{position:new Vec3(-8,64,10),eyeHeight:1.62},
      blockAt(p: Vec3) { return p.floored().equals(wheat.position) ? wheat : null; },
      canSeeBlock:()=>false,
      world:{raycast:(_eye: Vec3, _direction: Vec3, distance: number) =>
        blocked && distance >= 2 ? {name:'stone',position:new Vec3(-8,65,12)} : null},
    };
    expect(cropAgeAt(bot,at)).toEqual({value:7,max:7});
    expect(collectVisible(bot as never,at)).toBe(!blocked);
  });

  it('reports occlusion/distance cleanly for exact harvest cells instead of suggesting direction search', async () => {
    const at = { x: -8, y: 64, z: 20 };
    const wheat = Block.fromProperties(registry.blocksByName.wheat.id, { age: 7 });
    wheat.position = new Vec3(at.x, at.y, at.z);
    const bot = {
      registry,
      entity: { position: new Vec3(-8, 64, 10), eyeHeight: 1.62 },
      inventory: { items: () => [] },
      blockAt: (p: Vec3) => (p.floored().equals(wheat.position) ? wheat : null),
      findBlocks: () => [],
      canSeeBlock: () => false,
      world: { raycast: () => ({ name: 'stone', position: new Vec3(-8, 65, 14) }) },
    };
    const err = await skillCollect(bot as never, 'wheat', 1, { aborted: () => false } as never, false, true, undefined, at).catch(e => e);
    expect(err.message).toContain('视线被遮挡');
    expect(err.message).not.toContain('direction');
    expect(diagText({ kind: 'noStand' })).toContain('[x, z]');
    expect(diagText({ kind: 'noSupport', at: { x: 1, y: 70, z: 2 } })).toContain('[x, z]');
  });
});
