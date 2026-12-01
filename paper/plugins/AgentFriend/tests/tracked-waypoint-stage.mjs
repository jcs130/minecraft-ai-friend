// Integration stage for a dedicated synthetic Youer server, never the live server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { command } from 'file:///E:/MC/ops/rcon-client.mjs';

const [root, phase = 'before'] = process.argv.slice(2);
assert(root && ['before', 'after', 'stop'].includes(phase));
const game = resolve(root, 'game');
assert.equal((await readFile(resolve(game, '.tracked-waypoint-qa'), 'utf8')).trim(), 'SYNTHETIC_TRACKED_WAYPOINTS_ONLY');
const properties = resolve(game, 'server.properties');
const settings = await readFile(properties, 'utf8');
assert.match(settings, /^server-ip=127\.0\.0\.1$/m);
assert.match(settings, /^server-port=64721$/m);
assert.match(settings, /^rcon.port=64722$/m);
const rcon = line => command(line, 15000, { port: 64722, properties });
if (phase === 'stop') {
  await rcon('stop').catch(() => {});
  process.exit(0);
}

const mineflayer = createRequire('E:/MC/probe/package.json')('mineflayer');
const priorPath = resolve(root, 'receipt-before.json');
const output = resolve(root, 'receipt-' + phase + '.json');
const sleep = ms => new Promise(wait => setTimeout(wait, ms));
const channels = new Map();
const clients = [];
const checks = [];
const notes = {};
const check = (label, test) => { assert.ok(test, label); checks.push(label); };
const waitFor = async (fn, label, timeout = 12000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await sleep(80);
  }
  throw new Error('No response for ' + label);
};
async function join(username) {
  const bot = mineflayer.createBot({ host: '127.0.0.1', port: 64721, username,
    auth: 'offline', version: '1.21.1' });
  const lines = [];
  clients.push(bot);
  channels.set(bot, { lines, lastChat: 0 });
  bot.on('messagestr', line => lines.push(line));
  bot.on('error', error => { notes.clientError = error.message; });
  bot.on('kicked', message => { notes.kicked = String(message).slice(0, 240); });
  await new Promise((ready, error) => {
    bot.once('spawn', ready); bot.once('error', error);
    bot.once('kicked', reason => error(new Error(String(reason))));
  });
  await sleep(900);
  return bot;
}
async function send(bot, line) {
  const state = channels.get(bot);
  await sleep(Math.max(0, 1350 - (Date.now() - state.lastChat)));
  const start = state.lines.length;
  state.lastChat = Date.now();
  bot.chat(line);
  return () => state.lines.slice(start);
}
const tagged = (lines, prefix) => lines.filter(line => line.startsWith(prefix))
  .flatMap(line => {
    try { return [JSON.parse(line.slice(prefix.length))]; } catch { return []; }
  });
async function taggedCommand(bot, line, prefix, expected = () => true) {
  const read = await send(bot, line);
  try { return await waitFor(() => tagged(read(), prefix).findLast(expected), line); }
  catch (error) { notes.lastOutput = read().slice(-10); throw error; }
}
async function travel(bot, target, id, expectedStatus) {
  const command = '/mycli goto ' + target + ' --request-id ' + id + ' --json';
  const read = await send(bot, command);
  try {
    const receipt = await waitFor(() => tagged(read(), 'MC_TRAVEL_REQUEST ')
      .findLast(item => item.requestId === id && item.status === expectedStatus), command);
    return { receipt, lines: read };
  } catch (error) { notes.lastOutput = read().slice(-10); throw error; }
}
const query = (bot, id) => taggedCommand(bot, '/mycli goto result ' + id + ' --json',
  'MC_TRAVEL_REQUEST ', item => item.requestId === id);
const status = bot => taggedCommand(bot, '/mycli status --json', 'MC_STATUS ', item => Number.isFinite(item.mana));
const position = bot => [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z];
const close = (pose, expected) => pose.every((coordinate, i) => Math.abs(coordinate - expected[i]) < .2);
const warp = async (bot, x, z) => {
  await rcon('minecraft:tp ' + bot.username + ' ' + x + ' 81 ' + z);
  await waitFor(() => close(position(bot), [x, 81, z]), 'server-admin fixture teleport');
};

try {
  const owner = await join('QaTravelOwner');
  const observer = await join('QaTravelOther');
  if (phase === 'after') {
    const prior = JSON.parse(await readFile(priorPath, 'utf8'));
    check('original UUID recovered after restart', owner.player.uuid === prior.owner);
    const before = position(owner);
    const readback = await query(owner, prior.id);
    check('fresh session reads exact terminal receipt without starting travel',
      JSON.stringify(readback) === JSON.stringify(prior.arrival));
    check('readback kept the current position', close(position(owner), before));
    const duplicate = await travel(owner, 'snow', prior.id, 'arrived');
    check('same ID replay after restart returns original result', JSON.stringify(duplicate.receipt) === JSON.stringify(readback));
    check('replay after restart emits no new travel effect', duplicate.lines().every(line => !line.startsWith('MC_TRAVEL id=')));
    const hidden = await query(observer, prior.id);
    check('private result stays hidden after restart', hidden.reason === 'request_not_found' && hidden.target === undefined);
  } else {
    await rcon('minecraft:gamerule doMobSpawning false');
    await rcon('minecraft:gamemode survival ' + owner.username);
    await rcon('minecraft:gamemode survival ' + observer.username);
    await rcon('minecraft:fill 46 80 43 65 80 62 minecraft:stone');
    await rcon('minecraft:fill 46 81 43 65 86 62 minecraft:air');
    await warp(owner, 58.5, 52.5);
    await rcon('minecraft:op ' + owner.username);
    await send(owner, '/essentials:setwarp snow');
    await sleep(500);
    await rcon('minecraft:deop ' + owner.username);
    await warp(owner, 50.5, 52.5);
    const id = randomUUID();
    const initialMana = (await status(owner)).mana;
    const { receipt, lines } = await travel(owner, 'snow', id, 'arrived');
    const reached = [receipt.arrival.x, receipt.arrival.y, receipt.arrival.z];
    check('real public travel journals pending and the same-ID terminal arrival',
      tagged(lines(), 'MC_TRAVEL_REQUEST ').some(item => item.requestId === id && item.status === 'pending') && receipt.terminal);
    check('native landing and terminal location agree', close(position(owner), reached) && close(reached, [58.5, 81, 52.5]));
    const manaAfterCast = (await status(owner)).mana;
    check('exact single mana charge is backed by the native spell outcome',
      receipt.spentMana === 6 && lines().filter(line => line.startsWith('MC_TRAVEL id=snow mana=6 ')).length === 1
      && manaAfterCast >= initialMana - 6.01 && manaAfterCast < initialMana - 1);
    await warp(owner, 50.5, 52.5);
    check('query of known original is terminal without movement',
      JSON.stringify(await query(owner, id)) === JSON.stringify(receipt) && close(position(owner), [50.5, 81, 52.5]));
    const repeated = await travel(owner, 'snow', id, 'arrived');
    check('same tracked request does not move or charge again',
      close(position(owner), [50.5, 81, 52.5]) && repeated.lines().every(line => !line.startsWith('MC_TRAVEL id=')));
    const conflict = await travel(owner, 'arena', id, 'denied');
    check('same UUID with another target is rejected without replacing the original',
      conflict.receipt.reason === 'request_id_conflict' && (await query(owner, id)).target === 'snow');
    const hidden = await query(observer, id);
    check('different actor cannot see target, coordinates or debit for original ID',
      hidden.reason === 'request_not_found' && hidden.target === undefined && hidden.arrival === undefined && hidden.spentMana === undefined);

    await warp(owner, 61.5, 52.5);
    const saved = await taggedCommand(owner, '/mycli waypoint add 回执营地', 'MC_WAYPOINT_RESULT ', item => item.action === 'add');
    check('actual owner creates an owned point', saved.success === true);
    const shared = await taggedCommand(owner, '/mycli waypoint share 回执营地', 'MC_WAYPOINT_RESULT ', item => item.action === 'share');
    check('shared point has server-issued target', shared.point.target.startsWith('shared:'));
    await warp(owner, 51.5, 52.5);
    const privateArrival = await travel(owner, 'personal:回执营地', randomUUID(), 'arrived');
    check('owner tracked personal lane is available',
      privateArrival.receipt.target === 'personal:回执营地' && close(position(owner), [61.5, 81, 52.5]));
    await warp(observer, 51.5, 53.5);
    const personalDenied = await travel(observer, 'personal:回执营地', randomUUID(), 'denied');
    check('other role cannot use the private point',
      personalDenied.receipt.reason === 'not_found' && personalDenied.receipt.spentMana === 0
      && close(position(observer), [51.5, 81, 53.5]));
    const sharedArrival = await travel(observer, shared.point.target, randomUUID(), 'arrived');
    check('shared lane respects opt-in ownership and charges once',
      sharedArrival.receipt.spentMana === 6 && close(position(observer), [61.5, 81, 52.5]));
    await warp(observer, 51.5, 53.5);
    await rcon('minecraft:setblock 61 81 52 minecraft:stone');
    const blocked = await travel(observer, shared.point.target, randomUUID(), 'denied');
    check('blocked shared landing denies without movement or debit',
      blocked.receipt.reason === 'unsafe_landing' && blocked.receipt.spentMana === 0
      && close(position(observer), [51.5, 81, 53.5]));
    notes.unsafe = blocked.receipt;
    await rcon('minecraft:setblock 61 81 52 minecraft:air');
    await rcon('minecraft:op ' + owner.username);
    await send(owner, '//pos1 61,80,52');
    await send(owner, '//pos2 61,82,52');
    const defined = await send(owner, '/rg define tracked_waypoint_deny');
    await waitFor(() => defined().some(line => line.includes('tracked_waypoint_deny')), 'WorldGuard fixture define');
    await rcon('minecraft:deop ' + owner.username);
    const flagged = await rcon('rg flag -w world tracked_waypoint_deny entry deny');
    assert.match(flagged, /deny|拒绝/i, flagged);
    const protectedPoint = await travel(observer, shared.point.target, randomUUID(), 'denied');
    check('real WorldGuard denial is terminal and leaves the guest at origin with no debit',
      protectedPoint.receipt.reason === 'protected_entry' && protectedPoint.receipt.spentMana === 0
      && close(position(observer), [51.5, 81, 53.5]));
    notes.worldGuard = protectedPoint.receipt;

    notes.id = id;
    notes.owner = owner.player.uuid;
    notes.arrival = receipt;
    notes.initialMana = initialMana;
    notes.manaAfterCast = manaAfterCast;
  }
  await writeFile(output, JSON.stringify({ passed: true, ...notes, checks }, null, 2));
  console.log('Tracked waypoint real-server ' + phase + ': ' + checks.length + ' checks passed.');
} catch (error) {
  await writeFile(output, JSON.stringify({ passed: false, ...notes, checks, error: error.message }, null, 2));
  throw error;
} finally {
  clients.forEach(bot => bot.quit('synthetic stage complete'));
}
