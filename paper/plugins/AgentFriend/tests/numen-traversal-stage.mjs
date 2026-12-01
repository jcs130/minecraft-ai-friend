import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { command } from '../../../ops/rcon-client.mjs';
import { hostedBootstrapClient } from '../../../integrations/numen-hosting/src/bootstrap-client.mjs';
import { scopedMcpSessions } from '../../../integrations/numen-hosting/src/mcp-session.mjs';

// Use a fresh synthetic role for each run. Its fixture owner needs command(mycli).
const [fixtureFile, output, mode] = process.argv.slice(2);
const fixture = JSON.parse(await readFile(fixtureFile, 'utf8'));
const lab = resolve(fixture.lab);
const properties = join(lab, 'server.properties');
const config = await readFile(properties, 'utf8');
const { role, rconPort, bootstrapPort } = fixture;
assert.equal((await readFile(join(lab, '.numen-traversal-qa'), 'utf8')).trim(), 'SYNTHETIC_NUMEN_TRAVERSAL_ONLY');
assert.match(config, /^server-ip=127\.0\.0\.1\r?$/m);
assert(config.split(/\r?\n/).includes(`rcon.port=${rconPort}`));
assert(rconPort >= 49152 && bootstrapPort >= 49152);
assert.equal(role.serverId, 'qa');
assert.match(role.name, /^QaTraversal\d{1,4}$/);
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
async function lua(code, expected = ['completed', 'partial']) {
  const id = 'qa-' + randomUUID();
  let result = await body('call', { id, tool: 'lua', args: { code } });
  const deadline = Date.now() + 30_000;
  while (result.state === 'accepted' || result.state === 'pending') {
    assert(Date.now() < deadline, 'Original native request has not reached a terminal state');
    await wait(150);
    result = await body('result', { id });
  }
  assert.equal(result.id, id);
  assert(expected.includes(result.state), result.message);
  return result;
}
const practiceData = () => rc(`minecraft:data get entity ${role.name} BukkitValues`);
async function practiceProofs() {
  const data = await practiceData();
  return { door_passage: data.includes('agentfriend:traversal_door_proof'),
    ladder_ascent: data.includes('agentfriend:traversal_ladder_proof') };
}
const pose = () => rc(`minecraft:data get entity ${role.name} Pos`);
const open = () => lua(`local at={x=53,y=81,z=50}; numen_hosted.use.block(at); assert(numen_hosted.scan.block(at).properties.open == 'true', 'The actual door did not open')`);
const walk = (x, y, z) => lua(`numen_hosted.move.walk({x=${x},y=${y},z=${z}})`);

try {
  assert((await body('attach')).fenced);
  attached = true;
  epoch++;
  assert.equal((await body('transition', { mode: 'harness' })).mode, 'harness');
  heartbeat = setInterval(() => body('heartbeat').catch(() => {}), 2000);
  await rc('minecraft:difficulty peaceful');
  await rc(`minecraft:tp @a[tag=qd_traversal_fixture,name=!${role.name}] 0 -60 0`);
  await rc(`minecraft:tag ${role.name} add qd_traversal_fixture`);
  await rc('minecraft:forceload add 48 48');
  await wait(1000);
  await rc('minecraft:fill 49 80 48 59 80 52 minecraft:stone');
  await rc('minecraft:fill 49 81 48 59 87 52 minecraft:air');
  await rc('minecraft:setblock 53 81 50 minecraft:oak_door[half=lower,facing=east]');
  await rc('minecraft:setblock 53 82 50 minecraft:oak_door[half=upper,facing=east]');
  await rc('minecraft:fill 58 81 50 58 85 50 minecraft:stone');
  await rc('minecraft:fill 57 81 50 57 85 50 minecraft:ladder[facing=west]');
  await rc(`minecraft:tp ${role.name} 51.5 81 50.5`);
  await rc(`minecraft:gamemode survival ${role.name}`);
  await rc(`minecraft:item replace entity ${role.name} weapon.mainhand with minecraft:air`);
  await rc(`minecraft:item replace entity ${role.name} weapon.offhand with minecraft:air`);
  await lua("numen_hosted.mc.run('/mycli world practice start')");
  assert.match(await practiceData(), /"agentfriend:traversal_practice_active": 1b/);
  assert.deepEqual(await practiceProofs(), { door_passage: false, ladder_ascent: false });

  await open();
  await rc(`minecraft:tp ${role.name} 55.5 81 50.5`);
  assert.deepEqual(await practiceProofs(), { door_passage: false, ladder_ascent: false }, 'Teleport cannot prove a door crossing');
  await rc(`minecraft:tp ${role.name} 57.5 85 50.5`);
  assert.deepEqual(await practiceProofs(), { door_passage: false, ladder_ascent: false }, 'Teleport cannot prove a ladder ascent');

  await rc(`minecraft:tp ${role.name} 51.5 81 50.5`);
  await rc('minecraft:fill 53 81 50 53 82 50 minecraft:air');
  await rc('minecraft:setblock 53 81 50 minecraft:oak_door[half=lower,facing=east,open=false]');
  await rc('minecraft:setblock 53 82 50 minecraft:oak_door[half=upper,facing=east,open=false]');
  await open();
  await walk(55, 81, 50);
  const afterDoor = await practiceProofs();
  const doorPose = await pose();
  assert.match(doorPose, /\[55\.\d+d,\s*81\.0d,\s*50\.\d+d\]/);
  await walk(57, 85, 50);
  const last = await practiceProofs();
  const ladderPose = await pose();
  const ladderPosition = /\[57\.\d+d,\s*(\d+\.\d+)d,\s*50\.\d+d\]/.exec(ladderPose);
  assert(ladderPosition && Number(ladderPosition[1]) >= 84.5, ladderPose);
  let near = null;
  if (mode === 'walk-only') {
    await rc(`minecraft:tp ${role.name} 50.5 81 48.5`);
    const result = await lua('return numen_hosted.move.walk_only({x=57,y=81,z=48},2)');
    const nearPose = await pose();
    const match = /\[(\d+\.\d+)d,\s*(\d+\.\d+)d,\s*(\d+\.\d+)d\]/.exec(nearPose);
    assert(match, nearPose);
    const [x, y, z] = match.slice(1).map(value => Math.floor(Number(value)));
    assert((x-57)**2+(y-81)**2+(z-48)**2<=4, nearPose);
    const log = await readFile(join(lab,'logs/latest.log'),'utf8');
    assert(log.split(/\r?\n/).some(line => line.includes(role.name) && line.includes('at(57,81,48)') &&
      /dig=false place=false/.test(line)), 'Native walk-only route did not confirm disabled edits');
    await rc('minecraft:fill 49 81 47 51 83 49 minecraft:stone');
    await rc('minecraft:fill 50 81 48 50 82 48 minecraft:air');
    await rc(`minecraft:tp ${role.name} 50.5 81 48.5`);
    const blocked = await lua('return numen_hosted.move.walk_only({x=57,y=81,z=48},2)', ['blocked', 'failed']);
    assert(/no_path|no route|unreachable/i.test(blocked.message), blocked.message);
    const wall = await rc('minecraft:execute if block 51 81 48 minecraft:stone');
    assert(/通过|passed/i.test(wall), wall);
    near = { nearPose, nativeId: result.id, radius: 2, terrainEditsDisabled: true, blockedId: blocked.id,
      failedWithNativeReason: true, wallPreserved: true };
  }
  await writeFile(output, JSON.stringify({ afterDoor, last, doorPose, ladderPose, near }, null, 2));
  assert.deepEqual(afterDoor, { door_passage: true, ladder_ascent: false });
  assert.deepEqual(last, { door_passage: true, ladder_ascent: true });
} finally {
  clearInterval(heartbeat);
  if (attached) await body('release').catch(() => {});
  await mcp.close();
}
