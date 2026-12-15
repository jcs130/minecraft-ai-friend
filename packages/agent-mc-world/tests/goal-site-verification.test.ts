import { expect, it, vi } from 'vitest';
import { MinecraftWorld } from '../core/world.ts';
import { compileBlueprint } from '../core/blueprint-plan.ts';
import type { NormalizedBlueprint } from '../core/blueprint.ts';

function job(twoSteps = false) {
  const blueprint: NormalizedBlueprint = {
    site_mode: 'new', size_xyz: [3, 1, 1],
    layers: [[['minecraft:stone', 'minecraft:air', twoSteps ? 'minecraft:lantern' : 'minecraft:stone']]],
  };
  const plan = compileBlueprint(blueprint);
  const state: (string | null)[] = ['stone', 'air', twoSteps ? 'lantern' : 'stone'];
  const read = vi.fn(({ x }: {x: number}) => state[x] ? { name: state[x] } : null);
  const position = { x: 0, y: 64, z: 1 };
  const bot = { entity: { position }, game: { dimension: 'overworld' }, blockAt: read };
  const anchor = [0, 64, 0];
  const bound = { startedAt: 1 as number | null, cursor: plan.steps.length, anchor };
  const book = { realm: 'server/worldA', dimension: 'minecraft:overworld',
    get: () => ({ key: 'home', name: null, blueprint, plan }), binding: () => bound };
  const visible = { cell: (x: number) => x === 0 ? { state: 'stone', solid: true } : null };
  const world = Object.assign(Object.create(MinecraftWorld.prototype), {
    bridge: { bot }, blueprints: book, goalWorld: () => 'minecraft:worldA',
    realmKey: () => 'server/worldA', checkWorld: () => visible,
  });
  return { check: () => world.goalConstructionCheck('home', bot), world, read, book, bound, state, position };
}

it('accepts a finished nearby project even when its back wall is hidden, without loosening normal sight', () => {
  const {check, world} = job();
  expect(check()).toMatchObject({verdict: 'ok', text: expect.stringContaining('2/2')});
  expect(world.goalDoneSurvey('home')).toContain('不含外围整平');
  expect(world.checkWorld().cell(2)).toBeNull();
});
it('rechecks damaged, unloaded and required-air cells without leaking hidden materials or relying on cursor', () => {
  const {check, state, read} = job();
  expect(check().verdict).toBe('ok');
  state[2] = null;
  expect(check().verdict).toBe('unknown');
  state[2] = 'gold_block';
  expect(check().text).not.toMatch(/gold|金块|全到位|2\/2/);
  state[2] = 'stone'; state[1] = 'stone';
  expect(check().verdict).toBe('unknown');
  read.mockImplementation(() => { throw Error('unloaded'); });
  expect(check().verdict).toBe('unknown');
});
it('never extends checks to remote, unstarted, unfinished or cross-world jobs', () => {
  for (const tweak of ['far','unknown','realm','dimension','cursor','startedAt']) {
    const {check, read, bound, world, book, position} = job();
    if (tweak === 'far') position.x = 90;
    if (tweak === 'unknown') world.goalWorld = () => null;
    if (tweak === 'realm') book.realm = 'server/worldB';
    if (tweak === 'dimension') book.dimension = 'minecraft:the_end';
    if (tweak === 'cursor') bound.cursor = 0;
    if (tweak === 'startedAt') bound.startedAt = null;
    expect(check().verdict).toBe('unknown');
    expect(read).not.toHaveBeenCalled();
  }
});

it('accepts a confirmed manual last placement without moving the cursor or leaking hidden discrepancies', () => {
  const {check,world,book,bound,state} = job(true);
  expect(bound.cursor).toBeGreaterThan(1);
  bound.cursor--;
  const cursor = bound.cursor;
  expect(check().verdict).toBe('ok');
  expect(world.blueprintNoteOf('home', true)).toContain('2/2');
  for (const mismatch of ['gold_block',null,'air']) {
    state[2] = mismatch;
    expect(check().verdict).not.toBe('ok');
    expect(check().text).not.toMatch(/gold|金块|灯笼/);
  }
  state[2] = 'lantern'; state[1] = 'stone';
  expect(check().verdict).not.toBe('ok');
  expect(book.binding().cursor).toBe(cursor);
});
