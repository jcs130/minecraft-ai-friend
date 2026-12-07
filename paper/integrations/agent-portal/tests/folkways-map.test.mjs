import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeMapLease, parseFolkwaysObservation, parseMapObservation } from '../scripts/world-map-source.mjs';
import { validateMapState } from '../src/world-map.mjs';
import { folkwaysDimension, folkwaysExtent, folkwaysPoint, visiblePlayers } from '../public/world-map-model.js';

const now = Date.now();
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const roles = Object.entries({farmer:4,forester:3,smith:2,porter:2,quartermaster:1})
  .flatMap(([job,count]) => Array.from({length:count}, (_, index) => job + '-0' + (index+1)));
const residents = roles.map((roleId, index) => ({roleId,bodyUuid:uuid(index+1),name:'居民'+(index+1),
  x:index-5,y:64,z:1,yaw:10,pitch:0}));
const reply = fields => 'QD_FOLKWAYS_SETTLEMENT ' + JSON.stringify({status:'ready',world:folkwaysDimension,residents,...fields});

test('a Chinese RCON readback includes Folkways without dropping another known dimension', () => {
  const players = parseMapObservation({
    Pos: 'Visitor拥有以下实体数据：[0.0d, 64.0d, 10.0d]\nExplorer has the following entity data: [1.0d, 62.0d, 2.0d]',
    Rotation: 'Visitor拥有以下实体数据：[0.0f, 0.0f]\nExplorer has the following entity data: [0.0f, 0.0f]',
    Dimension: 'Visitor拥有以下实体数据："qiandengji:folkways_settlement"\nExplorer has the following entity data: "minecraft:overworld"',
  }, [{name:'Visitor',uuid:uuid(40)},{name:'Explorer',uuid:uuid(41)}]);
  assert.deepEqual(players.map(row=>row.dimension), [folkwaysDimension,'minecraft:overworld']);
  const payload={schemaVersion:1,sequence:1,observedAt:new Date(now).toISOString(),players,npcs:parseFolkwaysObservation(reply({})),maps:[]};
  assert.equal(validateMapState(payload,now).npcs.length,12);
  assert.equal(visiblePlayers({...payload,available:true},'居民',now).length,12);
  assert.deepEqual(visiblePlayers({...payload,available:true},'',now+20001),[]);
});

test('residents at working positions beyond the square still render', () => {
  assert.deepEqual(parseFolkwaysObservation(reply({status:'incomplete_or_unloaded'})),[]);
  assert.deepEqual(parseFolkwaysObservation(reply({residents:[...residents.slice(1),residents[1]]})),[]);
  const working = parseFolkwaysObservation(reply({residents:residents.map(row=>({...row,x:46,z:-24}))}));
  assert.equal(working.length,12);
  assert.ok(folkwaysPoint(working[0],folkwaysExtent(working)));
  assert.deepEqual(parseFolkwaysObservation(reply({residents:residents.map(row=>({...row,x:30000001}))})),[]);
  assert.deepEqual(folkwaysPoint({x:0,z:0}),{x:50,z:50});
  assert.equal(folkwaysPoint({x:33,z:0}),null);
});

test('map worker preserves its current lease and detects PID reuse on Windows', async () => {
  const current = Date.now();
  assert.equal(await activeMapLease({pid:process.pid,startedAt:new Date(current + 1000).toISOString()}),true);
  await assert.rejects(() => activeMapLease({pid:process.pid,startedAt:'unknown'}), /Inspect world map lock/);
  if (process.platform === 'win32') {
    assert.equal(await activeMapLease({pid:process.pid,startedAt:new Date(current - 600000).toISOString()}),false);
  }
});
