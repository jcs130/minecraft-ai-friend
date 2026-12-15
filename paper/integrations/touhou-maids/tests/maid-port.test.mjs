import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {createMaidPort,createCompanionPort,COMPANION_TOOL,maidCommand,MAID_CHANNEL,MAID_REQUEST_CHANNEL} from '../agent/maid-port.mjs';
const maid='e3228ffc-eb42-441d-a08c-3e5948a307e8', recipient='fce37da4-0183-4f20-a160-3fe49d871878';
const envelope=(action,id,data)=>({schema:1,protocol:'qiandengji-maids/v1',recipientUuid:recipient,action,requestId:id,ok:true,sampledAt:new Date().toISOString(),data});
test('nearby discovery has no invented maid identity and accepts its authenticated catalogue',async()=>{
  assert.equal(maidCommand({action:'nearby',requestId:'near'}).command,'/qdmaid nearby near');
  assert.throws(()=>maidCommand({action:'nearby',maidId:maid}),/unexpected/);
  const bot=client(),port=createMaidPort(bot),result=port.request({action:'nearby',requestId:'near'});
  bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(envelope('nearby','near',{maids:[{maidId:maid,owned:false,publicChatEnabled:true}]})))});
  assert.equal((await result).data.maids[0].maidId,maid);port.close();
});
test('visitor dialogue retains its own result without receiving owner context',async()=>{
  const bot=client(),events=[],port=createMaidPort(bot,{onChatResult:x=>events.push(x)});
  const result=port.request({action:'chat',maidId:maid,requestId:'visitor',text:'你好'});
  bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(envelope('chat','visitor',{maidId:maid,status:'pending',observation:{conversation:'nearby_visitor'}})))});
  assert.equal((await result).data.status,'pending');
  bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(envelope('chat-result','visitor',{maidId:maid,operationId:'visitor',status:'replied',observation:{conversation:'nearby_visitor',reply:'你好'}})))});
  assert.equal(events[0].data.observation.reply,'你好');port.close();
});
function client(){const bot=new EventEmitter();bot._client=new EventEmitter();bot._client.uuid=recipient;bot._client.write=()=>{};bot.chat=()=>{};return bot;}
test('brain reads choices without a write ID and selection retains its original operation ID',()=>{
  const read=maidCommand({action:'brain',maidId:maid});assert.equal(read.operationId,undefined);assert.match(read.command,/^\/qdmaid brain /);
  const selected=maidCommand({action:'brain',maidId:maid,choice:'dsh',requestId:'select-dsh'});
  assert.equal(selected.command,`/qdmaid brain ${maid} select-dsh dsh`);assert.equal(selected.operationId,'select-dsh');
  assert.throws(()=>maidCommand({action:'brain',maidId:maid,choice:'codex'}),/requestId/);
  assert.throws(()=>maidCommand({action:'brain',maidId:maid,choice:'dsh; say x',requestId:'bad'}),/exact ID/);
});
test('brain selection reply uses the same authenticated native transport',async()=>{
  const bot=client(),port=createMaidPort(bot),result=port.request({action:'brain',maidId:maid,requestId:'brain-read'});
  bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(envelope('brain','brain-read',{maidId:maid,selected:'native',choices:[{id:'dsh'}]})))});
  assert.equal((await result).data.choices[0].id,'dsh');port.close();
});
test('host adapter supports native dialogue and six equipment slots without raw model code',()=>{
  assert.equal(maidCommand({action:'chat',maidId:maid,requestId:'native-1',text:'跟我说说你的状态'}).command,`/qdmaid chat ${maid} native-1 跟我说说你的状态`);
  for(const hand of ['main','off','head','chest','legs','feet'])assert.equal(maidCommand({action:'equip',maidId:maid,requestId:'gear-1',hand,slot:3}).command,`/qdmaid equip ${maid} gear-1 ${hand} 3`);
  assert.throws(()=>maidCommand({action:'chat',maidId:maid,text:'你好'}),/retained requestId/);
});
test('workshop queries are read-only and crafting keeps its original operation ID',async()=>{
  const query=maidCommand({action:'workshop',maidId:maid,requestId:'workshop-read'});
  assert.equal(query.command,`/qdmaid workshop ${maid} workshop-read`);
  assert.equal(query.operationId,undefined);
  const make={action:'make',maidId:maid,requestId:'craft-1',workshopId:'home',recipeId:'minecraft:torch'};
  assert.equal(maidCommand(make).command,`/qdmaid make ${maid} craft-1 home minecraft:torch once chest`);
  assert.equal(maidCommand({...make,quantity:4,inventory:'backpack'}).command,`/qdmaid make ${maid} craft-1 home minecraft:torch 4 backpack`);
  for(const invalid of [{requestId:undefined},{workshopId:'home 1'},{recipeId:'torch'},{quantity:0},{quantity:1.5},{inventory:'public'}]){
    assert.throws(()=>maidCommand({...make,...invalid}));
  }
  const bot=client();const sent=[];bot.chat=command=>sent.push(command);
  const port=createMaidPort(bot,{timeoutMs:40});
  try{
    const read=port.request({action:'workshop',maidId:maid,requestId:'workshop-read'});
    bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(envelope('workshop','workshop-read',{maidId:maid,workshops:[{id:'home'}]})))});
    assert.equal((await read).data.workshops[0].id,'home');
    const result=await port.request(make);
    assert.equal(result.status,'unknown');assert.equal(result.operationId,'craft-1');assert.equal(result.retryAllowed,false);
    assert.deepEqual(sent,[query.command,maidCommand(make).command]);
  }finally{port.close();}
});
for(const advertised of [false,true])test(`workshop chooses its transport before sending (${advertised})`,async()=>{
  const bot=client(),sent=[];
  bot.chat=command=>sent.push(['command',command]);
  bot._client.write=(kind,packet)=>{
    if(packet.channel===MAID_REQUEST_CHANNEL)sent.push(['payload',JSON.parse(packet.data).command]);
  };
  const reply=value=>bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(value))});
  const port=createMaidPort(bot);
  try{
    reply(envelope('transport','transport',{requestChannel:MAID_REQUEST_CHANNEL,...(advertised?{workshop:true}:{})}));
    assert.equal(port.transport,'plugin_message');
    const result=port.request({action:'workshop',maidId:maid,requestId:'transport-check'});
    assert.deepEqual(sent,[[advertised?'payload':'command',`/qdmaid workshop ${maid} transport-check`]]);
    reply(envelope('workshop','transport-check',{maidId:maid,workshops:[]}));
    assert.equal((await result).ok,true);
  }finally{port.close();}
});
test('a direct craft write needs confirmed capability and is dispatched at most once',async()=>{
  const bot=client(),sent=[];
  bot._client.write=(_kind,packet)=>{if(packet.channel===MAID_REQUEST_CHANNEL)sent.push(JSON.parse(packet.data).command);};
  bot.chat=command=>sent.push(command);
  const port=createMaidPort(bot,{timeoutMs:40});
  const make={action:'make',maidId:maid,requestId:'craft-1',workshopId:'home',recipeId:'minecraft:torch'};
  try {
    assert.equal((await port.request(make)).status,'not_dispatched');
    assert.deepEqual(sent,[]);
    const transport=envelope('transport','transport',{requestChannel:MAID_REQUEST_CHANNEL,workshop:true});
    bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(transport))});
    const first=port.request(make), second=port.request(make);
    assert.equal((await port.request({...make,quantity:8})).reason,'request_conflict');
    const results=await Promise.all([first,second,port.request(make)]);
    assert.deepEqual(results.map(result=>result.status),['unknown','unknown','unknown']);
    assert.deepEqual(sent,[maidCommand(make).command]);
  } finally {port.close();}
});

test('receipt ignores a different operation, action or malformed completion on the same query',async()=>{
  const bot=client(),port=createMaidPort(bot,{timeoutMs:120});
  const original={maidId:maid,actorId:recipient,action:'make',operationId:'craft-1',status:'completed',goalCompleted:true,
    observation:{operationId:'craft-1',itemId:'minecraft:torch',quantity:4,count:4,inventory:'chest',verified:true,effectsApplied:true}};
  const deliver=data=>bot._client.emit('custom_payload',{channel:MAID_CHANNEL,
    data:Buffer.from(JSON.stringify(envelope('receipt','query-craft',data)))});
  try {
    const result=port.request({action:'receipt',maidId:maid,requestId:'query-craft',operationId:'craft-1',operationAction:'make'});
    deliver({...original,operationId:'unrelated'});
    deliver({...original,action:'follow'});
    deliver({...original,observation:{...original.observation,count:0}});
    deliver(original);
    assert.deepEqual((await result).data,original);
  } finally {port.close();}
});
test('command fallback resolves only authentic server system messages',async()=>{
  const bot=client(),port=createMaidPort(bot,{timeoutMs:1000});let done=false;
  const result=port.request({action:'context',maidId:maid,requestId:'ctx'}).then(r=>{done=true;return r;});
  const line='QD_MAID '+JSON.stringify(envelope('context','ctx',{maidId:maid,lifeState:'alive'}));
  bot.emit('messagestr',line,'chat',{},recipient);await new Promise(r=>setTimeout(r,10));assert.equal(done,false);
  bot.emit('messagestr',line,'system',{},null);assert.equal((await result).data.lifeState,'alive');port.close();assert.equal(bot.listenerCount('messagestr'),0);
});
for (const spellCast of [false, true]) test(`cast learns unlocked IDs, negotiates transport and checks effects (${spellCast})`, async () => {
  const bot = client();
  bot.chat = command => bot.emit('sent', 'command', command);
  bot._client.write = (_kind, packet) => {
    if (packet.channel === MAID_REQUEST_CHANNEL) bot.emit('sent', 'payload', JSON.parse(packet.data).command);
  };
  const deliver = value => bot._client.emit('custom_payload', {channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(value))});
  const port = createMaidPort(bot);
  const args = {action:'cast',maidId:maid,requestId:'cast-1',spellId:'astral_convergence'};
  try {
    assert.equal((await port.request(args)).status, 'not_dispatched');
    deliver(envelope('transport','transport',{requestChannel:MAID_REQUEST_CHANNEL,spellCast}));
    const context = port.request({action:'context',maidId:maid,requestId:'spellbook'});
    deliver(envelope('context','spellbook',{maidId:maid,companion:{rpg:{spells:[
      {id:'astral_convergence',unlocked:true}, {id:'ember_lance',unlocked:false},
    ]}}}));
    assert((await context).ok);
    assert.equal((await port.request({...args,spellId:'ember_lance'})).status, 'not_dispatched');
    const sent = once(bot, 'sent');
    const result = port.request(args);
    assert.deepEqual(await sent, [spellCast ? 'payload' : 'command', maidCommand(args).command]);
    const observed = {spellId:args.spellId,effectsApplied:true,hitTargetIds:[],healedTargetIds:[recipient]};
    const receipt = {maidId:maid,actorId:recipient,action:'cast',operationId:args.requestId,status:'applied',observation:observed};
    deliver(envelope('cast',args.requestId,{...receipt,operationId:'wrong-cast'}));
    deliver(envelope('cast',args.requestId,{...receipt,status:'sparkles'}));
    deliver(envelope('cast',args.requestId,{...receipt,observation:{...observed,spellId:'ember_lance'}}));
    deliver(envelope('cast',args.requestId,{...receipt,observation:{...observed,healedTargetIds:[]}}));
    deliver(envelope('cast',args.requestId,receipt));
    assert.deepEqual((await result).data,receipt);
  } finally { port.close(); }
});
test('owner death and native chat result are independent events, not request completion',async()=>{
  const bot=client(),life=[],chat=[];const port=createMaidPort(bot,{onLifecycle:x=>life.push(x),onChatResult:x=>chat.push(x)});
  for(const [action,id,data] of [['lifecycle','death-1',{maidId:maid,lifeState:'dead'}],['chat-result','chat-1',{maidId:maid,status:'replied'}]])
    bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(envelope(action,id,data)))});
  assert.equal(life.length,1);assert.equal(chat.length,1);port.close();
});
test('uncertain writes keep the original operation ID and never retry',async()=>{
  const bot=client();let writes=0;bot.chat=()=>writes++;const port=createMaidPort(bot,{timeoutMs:30});
  const result=await port.request({action:'chat',maidId:maid,requestId:'original-1',text:'你好'});
  assert.equal(result.status,'unknown');assert.equal(result.operationId,'original-1');assert.equal(result.retryAllowed,false);assert.equal(writes,1);port.close();
});

test('persisted recovery remains a lifecycle observation, separate from a context request',async()=>{
  const bot=client(),life=[];let writes=0;bot.chat=()=>writes++;
  const port=createMaidPort(bot,{onLifecycle:x=>life.push(x)});
  const recovery={eventId:'recovery-0123456789abcdef01234567',maidId:maid,observedAt:'2026-01-01T00:00:00Z',actualRevivalTimeKnown:false,persisted:true};
  const result=port.request({action:'context',maidId:maid,requestId:'ctx-recovery'});let done=false;result.then(()=>done=true);
  bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(envelope('lifecycle',recovery.eventId,{maidId:maid,lifeState:'unloaded_or_unavailable',recovery})))});
  await new Promise(r=>setTimeout(r,10));assert.equal(done,false);assert.equal(life.length,1);
  assert.deepEqual(life[0].data.recovery,recovery);
  bot.emit('messagestr','QD_MAID '+JSON.stringify(envelope('context','ctx-recovery',{maidId:maid,lifeState:'unloaded_or_unavailable',recovery})),'system',{},null);
  assert.equal((await result).data.lifeState,'unloaded_or_unavailable');assert.equal(writes,1);port.close();
});

const advertisedCompanion = {requestChannel:MAID_REQUEST_CHANNEL, companionFields:true, companionCommand:'/qdcompanion'};
function companionRig(options, legacy = false) {
  const bot = client(), sent = [];
  bot.chat = value => sent.push(['chat',value]);
  bot._client.write = (_,p) => {
    if (p.channel===MAID_REQUEST_CHANNEL) sent.push(['payload',JSON.parse(p.data).command]);
  };
  const port = (legacy ? createMaidPort : createCompanionPort)(bot, options);
  const deliver = value => bot._client.emit('custom_payload',{channel:MAID_CHANNEL,data:Buffer.from(JSON.stringify(value))});
  const hello = patch => envelope('transport','hello',{...advertisedCompanion,...patch});
  return {port,bot,sent,hello,deliver};
}
test('one public companion schema works on a legacy server without a new capability or second write',async()=>{
  assert.equal(COMPANION_TOOL.name,'mc_companions');
  assert.doesNotMatch(JSON.stringify(COMPANION_TOOL),/maid/i);
  const {port,sent,deliver} = companionRig();
  try {
    const query = port.request({action:'nearby',requestId:'see'});
    assert.deepEqual(sent,[['chat','/qdmaid nearby see']]);
    deliver(envelope('nearby','see',{maids:[{maidId:maid,name:'Maid',taskId:'resource:maid',fullOriginalEntityMaid:true}]}));
    assert.deepEqual((await query).data,{companions:[{companionId:maid,name:'Maid',taskId:'resource:maid',originalEntity:true}]});
    assert.equal((await port.request({action:'follow',maidId:maid,companionId:recipient,requestId:'no'})).status,'not_dispatched');
    assert.equal(sent.length,1);
  } finally {port.close();}
});
test('only a complete native handshake for this recipient and request channel changes the command on this connection',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:2_000_000_000_000});
  const {port,bot,hello,deliver,sent}=companionRig();
  try {
    bot.emit('messagestr','QD_MAID '+JSON.stringify(hello()),'system',null,null);
    assert.equal(port.transport,'rate_limited_command');
    for (const packet of [{...hello(),recipientUuid:maid}, hello({requestChannel:'unrelated'}), hello({companionFields:'true'}),hello({companionCommand:'/other'}),hello({companionFields:false})]) {
      deliver(packet);
      assert.equal(port.companionFields,false);
    }
    deliver(hello());
    assert.equal(port.companionFields,true);
    const list = port.request({action:'list',requestId:'list1'});
    deliver(envelope('list','list1',{companions:[{companionId:maid}]}));
    assert.equal((await list).data.companions[0].companionId,maid);
    const ctx = port.request({action:'context',companionId:maid,requestId:'context1'});
    deliver(envelope('context','context1',{companionId:maid,sessionKey:'stale'}));
    t.mock.timers.tick(80);
    deliver(envelope('context','context1',{companionId:recipient}));
    deliver(envelope('context','context1',{companionId:recipient,maidId:maid}));
    deliver(envelope('context','context1',{companionId:maid,sessionKey:'kept',taskId:'namespace:maid'}));
    assert.deepEqual((await ctx).data,{companionId:maid,sessionKey:'kept',taskId:'namespace:maid'});
    const result = port.request({action:'receipt',companionId:maid,operationId:'first-op',operationAction:'follow',requestId:'poll1'});
    t.mock.timers.tick(80);
    deliver(envelope('receipt','poll1',{companionId:maid,operationId:'bad',action:'follow'}));
    deliver(envelope('receipt','poll1',{companionId:maid,operationId:'first-op',action:'follow',status:'applied'}));
    assert.equal((await result).data.operationId,'first-op');
    assert.equal(sent.length,3);
    assert.match(sent[0][1],/^\/qdcompanion list /);
    assert.deepEqual(sent[1],['payload','/qdcompanion context '+maid+' context1']);
    assert.deepEqual(sent[2],['payload','/qdcompanion receipt '+maid+' first-op poll1']);
    bot._client.emit('end');
    assert.equal(port.companionFields,false);
    const next=createCompanionPort(bot);
    assert.equal(next.companionFields,false);
    next.close();
  } finally {port.close();}
});
test('compatibility listener, retained op and original speech survive a mid-flight handshake',async()=>{
  const updates=[];
  const {port,deliver,sent,hello}=companionRig({onLifecycle:e=>updates.push(e)},true);
  try {
    const send=port.request({action:'chat',maidId:maid,text:'literal /qdmaid text',requestId:'talk1'});
    deliver(hello());
    deliver(envelope('chat','talk1',{companionId:maid,status:'pending'}));
    assert.equal((await send).data.maidId,maid);
    assert.deepEqual(sent,[['chat','/qdmaid chat '+maid+' talk1 literal /qdmaid text']]);
    const send2=port.request({action:'chat',maidId:maid,text:'literal /qdmaid text',requestId:'talk2'});
    assert.deepEqual(sent[1],['payload','/qdcompanion chat '+maid+' talk2 literal /qdmaid text']);
    deliver(envelope('chat','talk2',{companionId:maid,status:'pending'}));
    await send2;
    deliver(envelope('lifecycle','event',{companionId:maid,recovery:{companionId:maid}}));
    assert.equal(updates[0].data.recovery.maidId,maid);
    assert.equal(sent.length,2);
  } finally {port.close();}
});
test('new command length is checked before sending; no speculative fallback',async()=>{
  const {port,deliver,sent,hello}=companionRig();
  try {
    deliver(hello());
    const req={action:'task',requestId:'op',companionId:maid,taskId:'example:'+'a'.repeat(192)};
    assert.equal((await port.request(req)).status,'not_dispatched');
    assert.deepEqual(sent,[]);
  } finally {port.close();}
});
