import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { command } from '../../../ops/rcon-client.mjs';
import { hostedBootstrapClient } from '../../../integrations/numen-hosting/src/bootstrap-client.mjs';
import { scopedMcpSessions } from '../../../integrations/numen-hosting/src/mcp-session.mjs';

// Use a fresh synthetic role for each run. The fixture owner needs command(mycli) and the synthetic body needs backpack.use.
const [fixtureFile, output, phase] = process.argv.slice(2);
const fixture = JSON.parse(await readFile(fixtureFile, 'utf8'));
const lab = resolve(fixture.lab);
const properties = join(lab, 'server.properties');
const config = await readFile(properties, 'utf8');
const { role, rconPort, bootstrapPort } = fixture;
assert.equal((await readFile(join(lab, '.numen-backpack-qa'), 'utf8')).trim(), 'SYNTHETIC_NUMEN_BACKPACK_ONLY');
assert.match(config, /^server-ip=127\.0\.0\.1\r?$/m);
assert(config.split(/\r?\n/).includes(`rcon.port=${rconPort}`));
assert(rconPort >= 49152 && bootstrapPort >= 49152);
assert.equal(role.serverId, 'qa');
assert.match(role.name, /^QaBackpack\d{1,4}$/);
const rc = text => command(text, 7000, { properties, port: rconPort });
const admission = hostedBootstrapClient({ endpoint: `http://127.0.0.1:${bootstrapPort}/v1/hosted-role`,
  controlKey: await readFile(join(lab, 'plugins/numen_hosted/server/hosted-model.key')) });
const admitted = await admission.admit(role);
assert.equal(admitted.roleUuid, role.roleUuid);
const scope = await admission.session(role);
const connect = await scopedMcpSessions({ coreDirectory: fixture.coreDirectory,
  endpointFor: () => scope.endpoint, tokenFor: () => scope.token });
const mcp = await connect(role);
const boot = randomUUID();
let epoch = 1;
let attached = false;
let heartbeat;
async function body(op, fields = {}) {
  const result = await mcp.callTool({ name: 'hosted_body', arguments: { op,
    companion: role.roleUuid, expectedOwner: role.numenOwnerUuid, expectedName: role.name,
    serverId: role.serverId, boot, epoch, ...fields } }, { signal: AbortSignal.timeout(35_000) });
  assert(!result.isError, `Hosted fixture refused ${op}`);
  return result.structuredContent ?? JSON.parse(result.content[0].text);
}
async function lua(code) {
  const id = 'qa-' + randomUUID();
  let result = await body('call', { id, tool: 'lua', args: { code } });
  const deadline = Date.now() + 30_000;
  while (result.state === 'accepted' || result.state === 'pending') {
    assert(Date.now() < deadline, 'Original native request has not reached a terminal state');
    await wait(150);
    result = await body('result', { id });
  }
  assert.equal(result.id, id);
  assert(['completed', 'partial'].includes(result.state), result.message);
  return result;
}

async function run(text) {
  const result = await lua(`local r=numen_hosted.mc.run(${JSON.stringify(text)}); for _,line in ipairs(r.output) do print(line) end`);
  let message = result.message;
  try { message = JSON.parse(message).message ?? message; } catch {}
  return String(message);
}

function record(response, tag) {
  const marker = tag + ' ';
  const output = response.split('stdout:\n').at(-1).split(/\r?\n/).find(line => line.startsWith(marker));
  assert(output, response.slice(0, 800));
  return JSON.parse(output.slice(marker.length));
}

async function backpack(operation) {
  const response = await run('/mycli inventory backpack ' + operation);
  const row = record(response, 'MC_BACKPACK');
  assert.equal(row.playerUuid, role.roleUuid);
  assert.equal(row.scope, 'minepacks_self');
  return row;
}

async function settle(first) {
  const request = first.requestId;
  const deadline = Date.now() + 20_000;
  for (let row = first; ; row = await backpack('result ' + request)) {
    if (row.status !== 'accepted') return row;
    assert(Date.now() < deadline, 'Practice request not settled');
    await wait(250);
  }
}
const proof = key => rc(`minecraft:data get entity ${role.name} BukkitValues.${JSON.stringify('agentfriend:' + key)}`);
const itemId = 'minecraft:oak_planks';
const depositId = 'p' + randomUUID().replaceAll('-', '');
const retrieveId = 'r' + randomUUID().replaceAll('-', '');

async function certificate() {
  const state = record(await run('/mycli guild certificates'), 'MC_GUILD_CERTIFICATES');
  return state.certificates.find(entry => entry.id === 'inventory_basic');
}

async function completeTraversal() {
  await rc('minecraft:forceload add 48 48');
  await wait(700);
  await rc('minecraft:fill 49 80 48 59 80 52 minecraft:stone');
  await rc('minecraft:fill 49 81 48 59 87 52 minecraft:air');
  await rc('minecraft:setblock 53 81 50 minecraft:oak_door[half=lower,facing=east]');
  await rc('minecraft:setblock 53 82 50 minecraft:oak_door[half=upper,facing=east]');
  await rc('minecraft:fill 58 81 50 58 85 50 minecraft:stone');
  await rc('minecraft:fill 57 81 50 57 85 50 minecraft:ladder[facing=west]');
  await rc(`minecraft:execute positioned 53 81 50 run minecraft:tp @a[distance=..10,name=!${role.name}] 0 -60 0`);
  await rc(`minecraft:tp ${role.name} 51.5 81 50.5`);
  await wait(500);
  await run('/mycli world practice start');
  await lua(`numen_hosted.gear.remove({slot='mainhand'}); numen_hosted.gear.remove({slot='offhand'}); assert(numen_hosted.inv.count('${itemId}') == 3)`);
  await lua("local at={x=53,y=81,z=50}; numen_hosted.use.block(at); assert(numen_hosted.scan.block(at).properties.open == 'true')");
  await lua('numen_hosted.move.walk({x=55,y=81,z=50})');
  await lua('numen_hosted.move.walk({x=57,y=85,z=50})');
  assert.match(await proof('traversal_door_proof'), /server_observed_native_action/);
  assert.match(await proof('traversal_ladder_proof'), /"ascent":[3-9]/);
}

try {
  assert((await body('attach')).fenced);
  attached = true;
  epoch++;
  assert.equal((await body('transition', { mode: 'harness' })).mode, 'harness');
  heartbeat = setInterval(() => body('heartbeat').catch(() => {}), 2000);
  if (phase === '--readback') {
    const expected = JSON.parse(await readFile(output, 'utf8'));
    assert.deepEqual(await backpack('result ' + expected.deposit.requestId), expected.deposit);
    assert.deepEqual(await backpack('result ' + expected.retrieve.requestId), expected.retrieve);
    const observed = await backpack('status');
    assert.equal(observed.ownWindowOpen, false);
    assert(Object.values(observed.proofs).every(Boolean), JSON.stringify(observed));
    await lua(`assert(numen_hosted.inv.count('${itemId}') == 3)`);
    assert.deepEqual(await certificate(), expected.certificate);
    console.log('PASS original Minepacks result and item conservation after fixture restart');
  } else if (phase === '--foreign') {
    const expected = JSON.parse(await readFile(output, 'utf8'));
    const observed = await backpack('result ' + expected.deposit.requestId);
    assert.equal(observed.status, 'unknown');
    assert.equal(observed.reason, 'unrecorded');
    assert.equal(observed.itemId, '');
    console.log('PASS independent Minepacks owner cannot read a foreign operation');
  } else {
    await rc('minecraft:difficulty peaceful');
    await rc(`minecraft:give ${role.name} ${itemId} 3`);
    await run('/mycli guild join');
    await run('/mycli guild exam start inventory_basic');
    const exam = record(await run('/mycli guild exam status'), 'MC_GUILD_EXAM');
    assert.equal(exam.examId, 'inventory_basic');
    assert.equal(exam.state, 'active');
    await run('/mycli list');
    await run('/mycli explain skills');
    await run('/mycli coach practice status');
    const initial = await backpack('status');
    assert(initial.eligible, JSON.stringify(initial));
    assert(initial.carriedPlainItemIds.includes(itemId), JSON.stringify(initial));
    assert.equal(initial.ownWindowOpen, false);
    assert.equal(initial.proofs.backpack_deposit, false);
    assert.equal(initial.proofs.backpack_retrieve, false);

    await rc('minecraft:forceload add -594 -313');
    await wait(700);
    await rc('minecraft:setblock -594 91 -313 minecraft:chest');
    await rc('minecraft:setblock -592 90 -313 minecraft:stone');
    await rc(`minecraft:tp ${role.name} -591.5 91 -312.5`);
    await run('/mycli arena stash');
    await lua("assert(numen_hosted.gui.view().menu ~= 'InventoryMenu')");
    const wrongWindow = await backpack(`deposit x${randomUUID().replaceAll('-', '')} ${itemId}`);
    assert.equal(wrongWindow.status, 'rejected');
    assert.equal(wrongWindow.reason, 'close_current_window');
    await lua(`assert(numen_hosted.gui.view().menu ~= 'InventoryMenu'); assert(numen_hosted.inv.count('${itemId}') == 3); assert(numen_hosted.gui.close())`);
    assert.equal((await backpack('status')).proofs.backpack_open, false);

    const early = await settle(await backpack(`retrieve ${retrieveId} ${itemId}`));
    assert.equal(early.status, 'rejected', JSON.stringify(early));
    assert.equal(early.reason, 'practice_deposit_required');
    const deniedReuse = await backpack(`deposit ${retrieveId} ${itemId}`);
    assert.equal(deniedReuse.reason, 'request_id_conflict');
    const deposit = await settle(await backpack(`deposit ${depositId} ${itemId}`));
    assert.equal(deposit.status, 'completed', JSON.stringify(deposit));
    assert.equal(deposit.moved, 1);
    assert.equal(deposit.bagCount, 1);
    assert.equal(deposit.carriedCount, 2);
    assert.equal(deposit.proofVerified, true);
    assert.deepEqual(await backpack(`deposit ${depositId} ${itemId}`), deposit);
    const inBetween = await backpack('status');
    assert.equal(inBetween.ownWindowOpen, false);
    assert.equal(inBetween.proofs.backpack_retrieve, false);

    const freshRetrieve = 'r' + randomUUID().replaceAll('-', '');
    const retrieve = await settle(await backpack(`retrieve ${freshRetrieve} ${itemId}`));
    assert.equal(retrieve.status, 'completed', JSON.stringify(retrieve));
    assert.equal(retrieve.moved, 1);
    assert.equal(retrieve.bagCount, 0);
    assert.equal(retrieve.carriedCount, 3);
    assert.equal(retrieve.proofVerified, true);
    assert.deepEqual(await backpack(`result ${freshRetrieve}`), retrieve);
    const final = await backpack('status');
    assert.equal(final.ownWindowOpen, false);
    assert(Object.values(final.proofs).every(Boolean), JSON.stringify(final));
    assert.match(await proof('feature_lesson_backpack_retrieve'), /1b/);
    await completeTraversal();
    const ready = record(await run('/mycli guild exam status'), 'MC_GUILD_EXAM');
    assert.equal(ready.state, 'ready', JSON.stringify(ready));
    assert.equal(ready.runId, exam.runId);
    await run('/mycli guild exam submit');
    const earned = await certificate();
    assert.equal(earned?.runId, exam.runId);
    await writeFile(output, JSON.stringify({
      early, wrongWindow, initial, deposit, inBetween, retrieve, final, certificate: earned,
    }, null, 2));
    console.log('PASS native Minepacks deposit/reopen/retrieve, possession conservation, owner checks, real traversal and same-run exam certificate');
  }
} finally {
  clearInterval(heartbeat);
  if (attached) {
    epoch++;
    try { await body('transition', { mode: 'paused' }); } catch {}
    try { await body('detach'); } catch {}
  }
  await mcp.close();
}
