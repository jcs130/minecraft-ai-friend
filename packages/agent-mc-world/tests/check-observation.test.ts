import { describe, expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { CHECK_MAX_ASSERTS, checkReport, parseAssert, parseChecks, renderChecks, type CheckWorld } from '../core/check.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { compactToolSchema } from '../src/client/context-budget.ts';
import { observationView } from '../core/perception-sight.ts';

describe('check unknown observations', () => {
  it('keeps the occupied support and tested front cells distinct, including successful assertions', () => {
    const world: CheckWorld = { position: () => [49.7, 90, 149.7],
      cell: (x, y, z) => x === 49 && y === 89 && z === 149 ? { state: 'netherrack', solid: true }
        : x === 51 ? null : { state: 'air', solid: false },
      inventory: () => new Map(), site: () => null, mark: () => null };
    const result = renderChecks([
      { ok: true, assert: { kind: 'at', at: [49, 89, 149], is: 'netherrack' } },
      { ok: true, assert: { kind: 'at', at: [50, 89, 150], is: 'netherrack' } },
      { ok: true, assert: { kind: 'at', at: [51, 89, 150], is: 'netherrack' } },
    ], world);
    expect(result).toContain('当前脚格 (49, 90, 149)');
    expect(result).toContain('#1 符合：');
    expect(result).toContain('(49, 89, 149)');
    expect(result).toContain('下界岩');
    expect(result).toContain('#2 (50, 89, 150)');
    expect(result).toContain('现在是空气');
    expect(result).toContain('#3 (51, 89, 150) 尚未观察');
    expect(result).not.toContain('全是空');
  });
  it('reports an all-matching air query as named cells and floors negative feet coordinates', () => {
    const world: CheckWorld = { position: () => [-.1, 64.5, -439.5],
      cell: () => ({ state: 'air', solid: false }), inventory: () => new Map(), site: () => null, mark: () => null };
    const result = renderChecks([{ ok: true, assert: { kind: 'at', at: [0, 64, 0], is: 'air' } }], world);
    expect(result).toContain('当前脚格 (-1, 64, -440)');
    expect(result).toContain('#1 符合：');
    expect(result).toContain('(0, 64, 0)');
  });
  it('keeps an occluded but loaded cell unknown without diagnosing an unloaded chunk', () => {
    const bot = { entity: { id: 1, position: new Vec3(.5, 64, .5), yaw: 0, pitch: 0 },
      blockAt: (p: Vec3) => p.z === -2 || p.z === -5
        ? { name: p.z === -2 ? 'stone' : 'farmland', shapes: [[0, 0, 0, 1, 1, 1]], position: p }
        : { name: 'air', shapes: [], position: p } };
    expect(bot.blockAt(new Vec3(0, 64, -5)).name).toBe('farmland');
    const view = observationView(bot as never);
    const world: CheckWorld = { cell: (x, y, z) => {
      const b = view.blockAt(new Vec3(x, y, z)); return b ? { state: b.name, solid: false } : null;
    }, inventory: () => new Map(), site: () => null, mark: () => null };
    const result = renderChecks([{ ok: true, assert: { kind: 'at', at: [0, 64, -5], is: 'air' } }], world);
    expect(result).toContain('0 条符合、1 条未验证');
    expect(result).toContain('遮挡');
    expect(result).not.toContain('区块没加载');
    expect(result).not.toContain('现在是耕地');
  });
  it('does not label an unknown count or another dimension as a chunk-loading problem', () => {
    const world: CheckWorld = { cell: () => null, inventory: () => new Map(), site: () => null,
      mark: () => ({ name: 'home', kind: 'bed', dimension: 'the_nether', pos: [0, 64, 0], verdict: 'other-dimension', found: null }) };
    const result = renderChecks([
      { ok: true, assert: { kind: 'all', box: { min: [0, 64, 0], max: [0, 64, 0] }, is: 'air' } },
      { ok: true, assert: { kind: 'mark', name: 'home' } },
    ], world);
    expect(result).toContain('2 条未验证');
    expect(result).toContain('格未观察');
    expect(result).toContain('别的维度');
    expect(result).not.toContain('没加载');
  });
});

describe('bounded block assertions on compact tools', () => {
  const at=[1,64,2];
  const known=(value:string)=>value==='oak_leaves'||value==='stone';
  it('retains the canonical single-cell form and batch bound in both compact catalogues', () => {
    const tool=MINECRAFT_TOOL_DECLS.find(t=>t.name==='mc_check')!;
    for(const parameterChars of [80,220]){
      const packed=compactToolSchema(tool,tool.parameters,{parameterChars}).schema as {
        properties:{checks:{description:string;items:{type:string}}};
      };
      expect(packed.properties.checks.description).toContain('"is":"stone"');
      expect(packed.properties.checks.description).toContain(String(CHECK_MAX_ASSERTS));
      expect(packed.properties.checks.items.type).toBe('object');
    }
  });
  it('accepts only unambiguous block spellings and never silently approves a conflicting assertion', () => {
    const ref=parseAssert({at,is:'oak_leaves'},known);
    for(const entry of [{at,block:'oak_leaves'},{at,kind:'block',block:'minecraft:oak_leaves'},
      {at,is:'minecraft:oak_leaves',block:'oak_leaves'}])expect(parseAssert(entry,known)).toEqual(ref);
    for(const entry of [{at,block:'unknown_block'},{at,block:'stone',is:'oak_leaves'},
      {at,kind:'other',block:'oak_leaves'},{at,inv:{stick:1},block:'stone'},{at,block:'stone',state:'up'},
      {at,block:'stone',is:null},{at,block:[]},{at}]){
      expect(parseAssert(entry,known)).toMatchObject({ok:false});
    }
    expect(parseChecks({checks:Array.from({length:17},()=>({at,block:'stone'}))})).toHaveProperty('error');
  });
  it('keeps unseen blocks unknown, independent of the input spelling or other invalid assertions', () => {
    const world:CheckWorld={cell:x=>x===1?null:{state:'stone',solid:true},inventory:()=>new Map(),
      site:()=>null,mark:()=>null};
    const report=checkReport([parseAssert({at,block:'stone'}),parseAssert({at:[3,64,1],block:'stone'}),
      parseAssert({at,block:'stone',is:'oak_leaves'})],world);
    expect(report.verified).toBeNull();
    expect(report.verdicts).toEqual(['unknown','ok','error']);
  });
});
