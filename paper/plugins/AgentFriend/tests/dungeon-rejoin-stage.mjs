import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { command } from '../../../ops/rcon-client.mjs';

const [directory, mineflayerPackage, evidence] = process.argv.slice(2);
const lab = resolve(directory);
assert.equal((await readFile(join(lab, '.dungeon-rejoin-qa'), 'utf8')).trim(), 'SYNTHETIC_DUNGEON_REJOIN_ONLY');
const properties = join(lab, 'server.properties');
const prop = await readFile(properties, 'utf8');
const option = (name) => prop.split(/\r?\n/).find((line) => line.startsWith(name + '='))?.slice(name.length + 1);
assert.equal(option('server-ip'), '127.0.0.1');
const port = Number(option('server-port')), rconPort = Number(option('rcon.port'));
assert(port >= 49152 && rconPort >= 49152 && port !== rconPort);
const rcon = (cmd) => command(cmd, 7000, { properties, port: rconPort });
const mineflayer = createRequire(resolve(mineflayerPackage))('mineflayer');
const suffix = String(Date.now()).slice(-6);
const clients = [];
async function connect(role) {
  const bot = mineflayer.createBot({host:'127.0.0.1', port, username:'QaRJ'+role+suffix, auth:'offline', version:'1.21.1'});
  clients.push(bot);
  bot.on('error', () => {});
  bot.receipts = [];
  bot.on('messagestr', (text) => {
    const found = /^(MC_SITE_DUNGEON_(?:RESULT|STATE)) (.*)$/.exec(text);
    if (found) try { bot.receipts.push({type:found[1], body:JSON.parse(found[2])}); } catch {}
  });
  await new Promise((done,reject) => {
    const timer = setTimeout(()=>reject(Error('agent did not spawn '+role)), 12000);
    bot.once('spawn',()=>{clearTimeout(timer);done();});
    bot.once('error',reject);bot.once('kicked',reject);
  });
  return bot;
}

async function eventually(predicate, label, timeout=9000, interval=150) {
  const end=Date.now()+timeout;
  do {
    const value=await predicate();
    if(value)return value;
    await wait(interval);
  } while(Date.now()<end);
  throw Error(label);
}

async function ask(bot, cmd, kind, accept=()=>true) {
  const after=bot.receipts.length;
  bot.chat(cmd);
  return eventually(() => bot.receipts.slice(after).find((r)=>r.type==='MC_SITE_DUNGEON_'+kind&&accept(r.body))?.body,
      bot.username+' did not receive '+kind+' for '+cmd);
}

function state(bot, noSite=false) {
  return ask(bot, '/mycli dungeon status'+(noSite?'':' rejoin_qa')+' --json', 'STATE');
}

const dimension = (bot) => rcon('minecraft:data get entity '+bot.username+' Dimension');
const position = (bot) => rcon('minecraft:data get entity '+bot.username+' Pos');
const returnCommand = (run) => '/mycli dungeon rejoin rejoin_qa '+run+' --json';
const returned = (bot, run) => ask(bot, returnCommand(run), 'RESULT',
  (row)=>row.action==='rejoin'&&row.runId===run&&row.status!=='pending');
const statusUntil = (bot, predicate, label, noSite=false) => eventually(async () => {
  const row=await state(bot,noSite);
  return predicate(row)?row:null;
},label,18000,1200);

try {
  await rcon('minecraft:execute in minecraft:the_nether run minecraft:fill 22 64 22 34 68 34 minecraft:air');
  await rcon('minecraft:execute in minecraft:the_nether run minecraft:fill 22 63 22 34 63 34 minecraft:stone');
  const a=await connect('A'), b=await connect('B'), outsider=await connect('C');
  for (const [bot, x] of [[a,52.5],[b,53.5]]) {
    await rcon('minecraft:tp '+bot.username+' '+x+' -60 50.5');
    await rcon('minecraft:effect give '+bot.username+' minecraft:resistance 180 4 true');
    for(const [slot,item] of [['head','helmet'],['chest','chestplate'],['legs','leggings'],['feet','boots']])
      await rcon('minecraft:item replace entity '+bot.username+' armor.'+slot+' with minecraft:iron_'+item);
    for(const [item,amount] of [['iron_sword',1],['bow',1],['arrow',16]])
      await rcon('minecraft:give '+bot.username+' minecraft:'+item+' '+amount);
  }
  await wait(400);
  const opened=await ask(a,'/mycli dungeon start rejoin_qa normal --json','RESULT',(row)=>row.action==='start');
  assert.equal(opened.success,true,JSON.stringify(opened));
  const run=opened.run;
  assert.equal(typeof run,'string');
  await statusUntil(a,(row)=>row.phase==='fighting'&&row.stage===1,'first room did not start');
  const already=await state(b);
  assert.equal(already.participant,true);
  await rcon('minecraft:kill @e[tag=afu_site_dungeon]');
  const cleared=await statusUntil(a,(row)=>row.stage===2&&row.phase==='moving','room one did not become the saved checkpoint');
  assert.equal(cleared.run,run);

  // The first member must already have been detached when the second member causes the pause.
  await rcon('minecraft:execute in minecraft:the_nether run minecraft:tp '+a.username+' 24.5 64 24.5');
  await wait(1400);
  await rcon('minecraft:execute in minecraft:the_nether run minecraft:tp '+b.username+' 30.5 64 30.5');
  const waiting=await statusUntil(a,(row)=>row.nextStep?.kind==='return_to_run','original absent member lost the return command',true);
  assert.equal(waiting.run,run);
  assert.equal(waiting.nextStep.runId,run);
  assert.equal(waiting.nextStep.command,'/mycli dungeon rejoin rejoin_qa '+run);
  const second=await state(b);
  assert.equal(second.nextStep.returnBy,waiting.nextStep.returnBy);

  const stranger=await returned(outsider,run);
  assert.equal(stranger.status,'denied');
  assert.equal(stranger.reason,'rejoin_unavailable');
  assert.equal(stranger.position,undefined);
  const wrong=await returned(a,randomUUID());
  assert.equal(wrong.status,'denied');
  assert.equal(wrong.position,undefined);
  const protectedExit=await returned(b,run);
  assert.equal(protectedExit.reason,'protected_exit');
  assert.match(await dimension(b),/minecraft:the_nether/);

  await rcon('minecraft:fill 48 -60 46 57 -56 54 minecraft:stone');
  const unsafe=await returned(a,run);
  assert.equal(unsafe.reason,'rejoin_landing_unavailable');
  assert.match(await dimension(a),/minecraft:the_nether/);
  await rcon('minecraft:fill 48 -60 46 57 -56 54 minecraft:air');

  const first=await returned(a,run);
  assert.equal(first.status,'arrived',JSON.stringify(first));
  assert.equal(first.world,'world');
  assert.match(await dimension(a),/minecraft:overworld/);
  const resumed=await statusUntil(a,(row)=>!row.paused&&row.stage===2,'first return did not resume room two');
  assert.equal(resumed.run,run);
  const replay=await returned(a,run);
  assert.equal(replay.status,'denied');
  const stillAvailable=await state(b);
  assert.equal(stillAvailable.nextStep.returnBy,waiting.nextStep.returnBy,'first return must not reset the second original member’s deadline');
  await rcon('worldguard:rg flag -w DIM-1 rejoin_exit_denied exit allow');
  await rcon('minecraft:execute in minecraft:the_nether run minecraft:tp '+b.username+' 25.5 64 25.5');
  const late=await returned(b,run);
  assert.equal(late.status,'arrived',JSON.stringify(late));
  assert.match(await dimension(b),/minecraft:overworld/);
  assert.notEqual(first.position.toString(),late.position.toString(),'second must not land on the first');
  const restore=await state(b);
  assert.equal(restore.participant,true);
  assert.equal(restore.run,run);
  assert.equal(restore.stage,2);
  assert.equal(restore.attemptsRemaining,cleared.attemptsRemaining);
  assert.deepEqual(restore.pendingRewards,cleared.pendingRewards);
  const current=b.entity.position;
  await b.lookAt(current.offset(74.5-current.x,0,50.5-current.z),true);
  b.setControlState('forward',true);
  try {
    await eventually(()=>b.entity?.position?.x>=68.5,'returning member did not actually walk into room two',10000);
  } finally {
    b.setControlState('forward',false);
  }
  const entered=await statusUntil(b,(row)=>row.stage===2&&row.insideCombatArea===true,'retained run did not recognize second-room arrival');
  assert.equal(entered.run,run);
  assert.match(await position(b),/\[/);
  const pass={passed:true,run,stage:restore.stage,returnBy:waiting.nextStep.returnBy,firstPosition:first.position,
    secondPosition:late.position,enteredSecondRoom:true,protectedExit:protectedExit.reason,unsafe:unsafe.reason,outsider:stranger.reason,world:late.world};
  if(evidence)await writeFile(resolve(evidence),JSON.stringify(pass,null,2)+'\n');
  console.log(JSON.stringify(pass));
} finally {
  for(const bot of clients)bot.quit();
}

