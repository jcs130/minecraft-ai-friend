import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it } from 'vitest';
import { assertStorageDigAllowed, storageRecoveryNote, withStorageRemoval } from '../core/storage-removal.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { parseSteps } from '../core/skills.ts';

const at = [3, 63, 5];
const chest = { name: 'chest', position: new Vec3(...at as [number,number,number]), stateId: 1 };
const bind = () => Object.assign(new EventEmitter(), { _client: new EventEmitter(), game: { dimension: 'overworld' } }) as unknown as Bot;
const check = (bot: Bot, block = chest) => assertStorageDigAllowed(bot, block as never);
const active = { aborted: () => false };

it('keeps storage unless a model explicitly selects that exact single block', async () => {
  const bot = bind();
  expect(() => check(bot)).toThrow(/储物容器，已保留/);
  await withStorageRemoval(bot, chest as never, active, async () => {
    expect(() => check(bot, { ...chest, position: chest.position.offset(1, 0, 0) })).toThrow(/储物容器，已保留/);
    expect(() => check(bot, { ...chest, stateId: 2 })).toThrow(/储物容器，已保留/);
    expect(() => check(bot)).not.toThrow(); // contents can be unknown
    expect(() => check(bot)).toThrow(/储物容器，已保留/);
  });
  expect(() => check(bot)).toThrow(/储物容器，已保留/);
});

it('does not permit the same storage coordinates in another world, or a cancelled operation', async () => {
  const bot = bind();
  installWorldIdentity(bot);
  bot._client.emit('login', { worldName: 'one' });
  await withStorageRemoval(bot, chest as never, active, async () => {
    bot._client.emit('respawn', { worldName: 'another' });
    expect(() => check(bot)).toThrow(/储物容器，已保留/);
  });
  let cancelled = false;
  await withStorageRemoval(bot, chest as never, { aborted: () => cancelled }, async () => {
    cancelled = true;
    expect(() => check(bot)).toThrow(/aborted/);
  });
});

it('does not lend explicit removal intent to concurrent native digging', async () => {
  const bot = bind();
  let advance!: () => void;
  const ready = new Promise<void>(resolve => { advance = resolve; });
  const removal = withStorageRemoval(bot, chest as never, active, async () => {
    await ready;
    expect(() => check(bot)).not.toThrow();
  });
  expect(() => check(bot)).toThrow(/储物容器，已保留/);
  advance();
  await removal;
});

it('only accepts storage:remove for a box naming one exact cell', () => {
  const call = { skill: 'excavate', shape: 'box', anchors: [at, at], storage: 'remove' };
  expect(parseSteps([call])).toMatchObject({ steps: [call] });
  expect(parseSteps([{ ...call, anchors: [at, [4, 63, 5]] }])).toMatchObject({ error: expect.stringContaining('一格容器') });
});


it('does not count the chest shell, preowned stacks or sealed contents as recovered stock', () => {
  const record={x:1,y:2,z:3,dimension:'overworld',name:'chest',observedAt:1,usedSlots:3,slots:27,
    items:[{name:'coal',count:2},{name:'coal',count:5},{name:'chest',count:1}]};
  const before=new Map([['coal',100]]);
  const after=new Map([['coal',103],['chest',1]]);
  expect(storageRecoveryNote('chest',record,null,before,after)).toMatch(/×4.*×1.*不能据此断定丢失/);
  expect(storageRecoveryNote('shulker_box',record,null,before,after)).toContain('重放');
  expect(storageRecoveryNote('ender_chest',record,null,before,after)).toContain('账号共享');
});

it('does not mine a selected chest then transfer from a different nearby container by accident', () => {
  const dig={ skill:'harvest',at,block:'chest' };
  const take={skill:'take',item:'arrow',count:8};
  const elsewhere={...take,at:[7,63,5]};
  for(const transfer of [take,{...take,skill:'stow'},{...take,at},{...take,from:'open'}]){
    expect(parseSteps([dig,transfer])).toMatchObject({error:expect.stringMatching(/harvest.*未拆.*"at":\[3,63,5\]/)});
  }
  for(const steps of [[dig],[dig,elsewhere],[dig,{skill:'stow',item:'chest',count:1}],[{...dig,block:'oak_log'},take],[take]]){
    expect(parseSteps(steps)).toHaveProperty('steps');
  }
});
