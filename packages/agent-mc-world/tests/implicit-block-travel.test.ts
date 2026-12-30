import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { unloadedApproachNote } from '../core/cell-facts.ts';
import { Executor } from '../core/executor.ts';
import { skillTake } from '../core/skills-container.ts';
import { skillUse } from '../core/skills-interact.ts';
import type { SkillCall } from '../core/skills.ts';

const load = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const far: [number, number, number] = [-490, 71, -440];
const use: SkillCall = {skill:'use',at:far};
const take: SkillCall = {skill:'take',item:'bread',count:4,at:far};
const ctx = {aborted:()=>false} as never;

for (const version of ['1.21.1', '1.21.11']) describe('implicit block approach ' + version, () => {
  const registry = load('prismarine-registry')(version);
  const Block = load('prismarine-block')(registry);
  function rig() {
    let id = 0;
    const write = vi.fn(), goto = vi.fn(), activateBlock = vi.fn(), equip = vi.fn();
    const position = new Vec3(612.5,71,-958.5);
    const blockAt = vi.fn((_p:Vec3):any => null);
    const bot = Object.assign(new EventEmitter(), {
      version, registry, _client:Object.assign(new EventEmitter(), {write}),
      entity:{id:1,position,onGround:true,height:1.8,yaw:0}, entities:{},players:{},
      game:{dimension:'overworld',gameMode:'survival'},health:20,food:20,
      heldItem:null,currentWindow:null,inventory:{slots:Array(46).fill(null),selectedItem:null,items:()=>[]},
      findBlocks:()=>[], blockAt, pathfinder:{goto,isMoving:()=>false},activateBlock,equip
    });
    const exec = new Executor({getBot:()=>bot as never,nextId:()=>++id,
      report:vi.fn(),busyWith:()=> 'held for test',
      log:{child(){return this;},info(){},warn(){},error(){},debug(){},trace(){},emit(){}} as never});
    return {bot:bot as never,exec,position,write,goto,activateBlock,equip,blockAt};
  }
  it('rejects an unloaded first click before it can preempt an existing task', () => {
    const {exec,goto,write} = rig();
    expect(exec.submitDetailed([{skill:'chat',text:'first'}], 'append').accepted).toBe(true);
    const waiting = exec.status().waiting.map(t=>t.id);
    expect(waiting.length).toBe(1);
    const result = exec.submitDetailed([use,take], 'now');
    expect(result.rejection?.rule).toBe('interaction.unloaded-distance');
    expect(result.receipt).toMatch(/未加载.*goto/);
    expect(exec.status().waiting.map(t=>t.id)).toEqual(waiting);
    expect(goto).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
  it('preflights direct take and resolves relative positions at the current feet', () => {
    const {exec} = rig();
    expect(exec.submitDetailed([take], 'replace').rejection?.rule).toBe('interaction.unloaded-distance');
    const relative:SkillCall = {skill:'use',at:['~90','~','~']};
    expect(exec.submitDetailed([relative], 'now').rejection?.rule).toBe('interaction.unloaded-distance');
  });
  it('does not turn a combined itinerary into a false admission error', () => {
    const {exec} = rig();
    expect(exec.submitDetailed([{skill:'goto',at:[-489,71,-440]},take], 'replace').accepted).toBe(true);
    expect(exec.submitDetailed([use], 'append').accepted).toBe(true);
  });
  it('rechecks after a teleport even if the column was present at admission', async () => {
    const {bot,exec,position,write,goto,activateBlock,equip} = rig();
    position.set(-489.5,70,-440.5);
    expect(exec.submitDetailed([use,take], 'append').accepted).toBe(true);
    position.set(612.5,71,-958.5);
    await expect(skillUse(bot,use,ctx)).rejects.toMatchObject({code:'target-not-ready',message:expect.stringContaining('goto')});
    await expect(skillTake(bot,take,ctx)).rejects.toMatchObject({code:'target-not-ready',message:expect.stringContaining('goto')});
    for (const action of [goto,write,equip,activateBlock]) expect(action).not.toHaveBeenCalled();
  });
  it('leaves nearby, vertical and loaded targets alone without extra scans', () => {
    const {bot,position,blockAt} = rig();
    position.set(-0.2,31,0.5);
    expect(unloadedApproachNote(bot,{x:63,y:131,z:0})).toBeNull();
    expect(blockAt).not.toHaveBeenCalled();
    expect(unloadedApproachNote(bot,{x:64,y:31,z:0})).toContain('65 格');
    blockAt.mockReturnValue(Block.fromStateId(registry.blocksByName.chest.defaultState,0));
    expect(unloadedApproachNote(bot,{x:64,y:31,z:0})).toBeNull();
    expect(blockAt).toHaveBeenCalledTimes(2);
  });
  it('does not interpret an aimed projectile as a request to walk', () => {
    const {exec} = rig();
    const result = exec.submitDetailed([{skill:'use',item:'bow',at:far}], 'replace');
    expect(result.rejection?.rule).not.toBe('interaction.unloaded-distance');
  });
});
