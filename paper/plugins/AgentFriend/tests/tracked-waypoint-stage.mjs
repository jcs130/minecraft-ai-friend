// Integration stage for a dedicated synthetic Youer server, never the live server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { command } from 'file:///E:/MC/ops/rcon-client.mjs';

const [root, phase = 'before'] = process.argv.slice(2);
assert(root && ['before', 'after', 'health', 'stop'].includes(phase));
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
      .findLast(item => item.requestId === id && item.status !== 'pending'), command);
    assert.equal(receipt.status, expectedStatus, target + ' returned ' + receipt.status + ' / ' + receipt.reason);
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
  const cohort = process.env.QA_TRAVEL_COHORT || '';
  assert.match(cohort, /^[0-9]{0,2}$/);
  const owner = await join((phase === 'health' ? 'QaBookOwner' : 'QaTravelOwner') + cohort);
  const observer = await join((phase === 'health' ? 'QaBookGuest' : 'QaTravelOther') + cohort);
  if (phase !== 'after') {
    // The blank fixture uses the legacy skill ledger. Qualify through ordinary gameplay.
    await send(owner, '/mycli skills learn travel');
    await send(observer, '/mycli skills learn travel');
  }
  if (phase === 'health') {
    const waypoints = (bot, sub = '') => taggedCommand(bot, '/mycli waypoint' + sub + ' --json', 'MC_WAYPOINT_LIST ');
    const action = (bot, sub) => taggedCommand(bot, '/mycli waypoint ' + sub, 'MC_WAYPOINT_RESULT ');
    const ordinary = async (bot, target, status) => {
      const read = await send(bot, '/mycli goto ' + target);
      const terminal = await waitFor(() => read().find(s => s.startsWith('MC_TRAVEL target=' + target + ' status=') && !s.includes('status=pending')), target);
      assert.ok(terminal.includes('status=' + status + ' '), terminal);
      // The deployed Numen parser uses fullmatch, including the end of the reason code.
      for (const line of read().filter(s => s.startsWith('MC_TRAVEL target=')))
        assert.match(line, /^MC_TRAVEL target=\S+ status=(pending|arrived|denied) reason=[a-z0-9_]+$/);
      return read();
    };
    await rcon('minecraft:gamerule doMobSpawning false');
    const floor = await rcon('minecraft:fill 14 78 12 29 80 26 minecraft:stone');
    notes.fixtureFloor = floor.slice(0,120);
    assert.ok(!/not loaded|未加载|未被加载/i.test(floor), 'use the loaded spawn chunks');
    await rcon('minecraft:fill 14 81 12 29 88 26 minecraft:air');
    await warp(owner, 18.5, 18.5);
    await warp(observer, 24.5, 21.5);
    if ((await waypoints(owner)).points.some(row => row.name === 'tower')) await action(owner, 'remove tower');
    await rcon('minecraft:op ' + owner.username);
    try { await send(owner, '/essentials:setwarp castle'); await sleep(700); }
    finally { await rcon('minecraft:deop ' + owner.username); }
    check('not every configured warp is an advertised public destination', !(await waypoints(observer)).publicTargets.includes('castle'));
    check('ordinary account creates a bookmark', (await action(owner,'add tower')).success);
    const share = await action(owner,'share tower');
    check('directory verifies an exact published warp by the same owner',
      share.success && (await waypoints(observer)).publicTargets.includes('castle'));
    const directory = await waypoints(observer,' shared');
    check('shared read has bounded pages and does not teleport',
      directory.pageSize === 4 && directory.scope === 'shared' && close(position(observer), [24.5,81,21.5]));
    const arrived = await ordinary(observer,'castle','arrived');
    check('public shortcut has exactly one settlement', close(position(observer),[18.5,81,18.5])
      && tagged(arrived, 'MC_TRAVEL_SETTLEMENT ').filter(r => r.spentMana === 6).length === 1);
    const same = await ordinary(observer,'castle','arrived');
    check('ordinary repeat at destination costs zero', tagged(same,'MC_TRAVEL_SETTLEMENT ').some(r => r.spentMana === 0));
    await warp(observer, 24.5, 21.5);
    const invalid = await ordinary(observer, 'list', 'denied');
    check('ordinary invalid destination has a machine denial', invalid.some(l => l.includes('reason=unknown_destination')));
    const noWorld = await travel(observer, 'overworld', randomUUID(), 'denied');
    check('original tracked rejection points to a read only directory', noWorld.receipt.retryable === false
      && noWorld.receipt.nextRead === '/mycli waypoint' && noWorld.receipt.spentMana === 0);
    await warp(owner, 24.5, 18.5);
    await rcon('minecraft:fill 18 79 18 18 80 18 minecraft:air');
    const guest = await travel(observer, share.point.target, randomUUID(), 'denied');
    const refused = tagged(await ordinary(observer, share.point.target, 'denied'), 'MC_WAYPOINT_RESULT ')
      .find(row => row.status === 'denied');
    check('ordinary shared refusal preserves the original shared target and read scope',
      refused?.point?.target === share.point.target && refused.nextRead === '/mycli waypoint shared'
      && refused.retryable === false && refused.spentMana === 0);
    check('no alternate landing for shared point or public shortcut', guest.receipt.reason === 'unsafe_landing'
      && (await ordinary(observer,'castle','denied')).some(l => l.includes('reason=unsafe_landing'))
      && close(position(observer),[24.5,81,21.5]));
    const repaired = (await waypoints(owner, ' list')).points.find(row => row.name === 'tower');
    check('read-only alternate does not rewrite the saved position', repaired.y === 81 && repaired.landingY === 79
      && repaired.alternateSupport === true && close(position(owner), [24.5,81,18.5]));
    const first = await ordinary(owner, 'personal:tower', 'arrived');
    check('missing two blocks resolves vertically, one fee and one terminal receipt', close(position(owner),[18.5,79,18.5])
      && tagged(first, 'MC_WAYPOINT_RESULT ').filter(r => r.success && r.spentMana === 6).length === 1);
    await action(owner,'unshare tower');
    check('withdrawal removes shortcut without restart', !(await waypoints(observer)).publicTargets.includes('castle'));
    await warp(owner, 24.5, 18.5);
    await rcon('minecraft:setblock 18 80 18 minecraft:spruce_stairs[facing=east,half=bottom,shape=straight]');
    const second = await travel(owner,'personal:tower',randomUUID(),'arrived');
    check('unsafe stair support resolves one safe cardinal block, never across walls', second.receipt.spentMana === 6
      && close(position(owner),[18.5,81,17.5]));
    await rcon('minecraft:setblock 18 82 18 minecraft:stone');
    const head = await travel(owner,'personal:tower',randomUUID(),'denied');
    check('obstructed original is never redirected or charged', head.receipt.reason === 'unsafe_landing'
      && head.receipt.spentMana === 0 && close(position(owner),[18.5,81,17.5]));
    check('private bookmarks stay invisible to another player', !(await waypoints(observer)).points.some(row => row.name === 'tower'));
  } else if (phase === 'after') {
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
    // Reset only the specific synthetic fixture so the same suite can run again.
    await rcon('rg remove -w world tracked_waypoint_deny');
    const old = await taggedCommand(owner, '/mycli waypoint list --json', 'MC_WAYPOINT_LIST ');
    if (old.points.some(row => row.name === '回执营地'))
      await taggedCommand(owner, '/mycli waypoint remove 回执营地', 'MC_WAYPOINT_RESULT ', row => row.action === 'remove' && row.success);
    await rcon('minecraft:fill 46 80 43 63 80 62 minecraft:stone');
    await rcon('minecraft:fill 46 81 43 63 86 62 minecraft:air');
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
