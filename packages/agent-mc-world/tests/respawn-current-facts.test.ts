import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

function fixture() {
  const r = methodHarness('1.21.1');
  const world = r.world as any;
  Object.assign(r.bot, {username:'TestPlayer'});
  world.hookBotEvents(r.bot);
  const read = () => r.world.requestFacts()!.parts!.find(row => row.key === 'respawn')?.text;
  const ack = (position = 'system', sender: string | null = null) =>
    r.bot.emit('message', { translate: 'block.minecraft.set_spawn', toString: () => 'Respawn point set' }, position, sender);
  const use = (x: number) => (r.bot._client as any).write('block_place', {location: {x, y:64, z:3}, direction:1});
  return {...r, world, read, ack, use};
}

it('publishes the same observed bed head in current facts and snapshots without refreshing its observation time', () => {
  const r = fixture();
  try {
    const bed = r.bot.registry.blocksByName.white_bed;
    for (let id = bed.minStateId; id <= bed.maxStateId; id++) {
      r.set(5,64,3,id);
      const props = r.bot.blockAt(new Vec3(5,64,3)).getProperties();
      if (props.facing === 'east') r.set(props.part === 'head' ? 11 : 10,64,3,id);
    }
    r.set(0,64,0,'red_bed'); // A closer bed is unrelated.
    r.use(10);
    expect(r.read()).toContain('尚未核实');
    r.ack();
    const first = r.read()!;
    expect(first).toContain('(11, 64, 3)，来源 bed');
    expect(first).toMatch(/观测于 \d{4}-\d{2}-\d{2}T/);
    expect(r.world.renderSnapshotEvent()).toContain(first);
    const facts = r.world.requestFacts();
    expect(facts.partKeys).toContain('respawn');
    expect(facts.text.split(first)).toHaveLength(2);
    r.bot.emit('sleep');
    expect(r.read()).toBe(first);
    expect(r.said).toEqual([]);
  } finally { r.close(); }
});

it('keeps an owned point through sleep, ordinary clicks and player messages, and requires a unique confirmed target', () => {
  const r = fixture();
  try {
    r.bot.game.dimension='the_nether';
    r.set(8,64,3,'respawn_anchor'); r.set(9,64,3,'respawn_anchor');
    r.use(8); r.ack('game_info');
    const first = r.read()!;
    expect(first).toMatch(/下界.*\(8, 64, 3\)，来源 anchor/);
    r.use(4); r.bot.emit('sleep');
    r.ack('chat','00000000-0000-0000-0000-000000000001');
    r.ack('system','00000000-0000-0000-0000-000000000001');
    expect(r.read()).toBe(first);
    // A different sent use with no block reading can be the recipient of the acknowledgement.
    r.use(8);
    const missing = vi.spyOn(r.bot,'blockAt').mockImplementation(() => { throw new Error('unloaded'); });
    try { expect(() => r.use(42)).not.toThrow(); } finally { missing.mockRestore(); }
    r.ack(); expect(r.read()).toContain('尚未核实');
    r.use(8); r.use(9); r.ack();
    expect(r.read()).toContain('尚未核实');
    expect(r.world.freshSpawnNote()).not.toContain('(8,');
    r.use(8);
    const clock = vi.spyOn(Date,'now').mockReturnValue(Date.now()+6000);
    try { r.ack(); expect(r.read()).toContain('尚未核实'); } finally { clock.mockRestore(); }
    r.ack(); expect(r.read()).toContain('尚未核实');
    r.bot.emit('spawnReset');
    expect(r.read()).toContain('已确认失效');
    r.bot.emit('sleep');
    expect(r.read()).toContain('已确认失效');
  } finally {r.close();}
});

it('isolates current spawn coordinates and pending acknowledgements across native worlds, players and connections', () => {
  const r = fixture();
  const dispose = installWorldIdentity(r.bot as unknown as Bot);
  try {
    const enter = (worldName:string) => r.bot._client.emit('respawn',{worldName});
    r.set(9,64,3,'respawn_anchor');
    enter('fixture:first'); r.use(9); r.ack();
    expect(r.read()).toContain('(9, 64, 3)');
    r.use(9); enter('fixture:second'); r.ack();
    expect(r.read()).toContain('尚未核实');
    r.use(9); r.ack();
    Object.assign(r.bot,{username:'OtherPlayer'});
    expect(r.read()).toContain('尚未核实');
    r.use(9); r.ack();
    r.world.bridge.connected=false;
    expect(r.read()).toBeUndefined();
    r.world.connectionGeneration++; r.world.bridge.connected=true;
    expect(r.read()).toContain('尚未核实');
  } finally {dispose(); r.close();}
});

it('hydrates only this logged-in UUID from its owned local server save and records a read time', () => {
  const r = fixture();
  const dir = mkdtempSync(join(tmpdir(),'respawn-save-'));
  try {
    const uuid = '00000000-0000-4000-8000-000000000001';
    const tag = (key: string, n: number) => {
      const value = Buffer.alloc(4); value.writeInt32BE(n);
      return Buffer.concat([Buffer.from([3,0,key.length]), Buffer.from(key), value]);
    };
    const data = Buffer.concat([Buffer.from([10,0,0]), tag('SpawnX',37),tag('SpawnY',80),tag('SpawnZ',15),Buffer.from([0])]);
    mkdirSync(join(dir,'world','playerdata'),{recursive:true});
    writeFileSync(join(dir,'world','playerdata',uuid+'.dat'),data);
    writeFileSync(join(dir,'server.properties'),'server-port=25571\nlevel-name=world\n');
    Object.assign(r.bot,{player:{uuid}});
    const peer={remoteAddress:'203.0.113.1',remotePort:25571};
    Object.assign(r.bot._client,{socket:peer});
    const owned=vi.spyOn(r.world.mcServer,'ownedDirectory').mockReturnValue(dir);
    r.world.hydratePersonalSpawn();
    expect(r.read()).toContain('尚未核实');
    peer.remoteAddress='127.0.0.1'; peer.remotePort=25570;
    r.world.hydratePersonalSpawn(); expect(r.read()).toContain('尚未核实');
    peer.remotePort=25571; owned.mockReturnValue(null);
    r.world.hydratePersonalSpawn(); expect(r.read()).toContain('尚未核实');
    owned.mockReturnValue(dir);
    r.world.hydratePersonalSpawn();
    const original=r.read();
    expect(original).toContain('(37, 80, 15)，来源 player.dat，方块类型未核实');
    r.bot.emit('sleep'); r.use(0);
    expect(r.read()).toBe(original);
    Object.assign(r.bot,{player:{uuid:'00000000-0000-4000-8000-000000000002'}});
    r.world.hydratePersonalSpawn(); expect(r.read()).toContain('尚未核实');
  } finally {r.close(); rmSync(dir,{recursive:true,force:true});}
});
