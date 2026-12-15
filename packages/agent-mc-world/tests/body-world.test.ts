import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBodyAdapterWorld, createMinecraftTaskAgentTool, createMinecraftTaskVerifier, MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS,
  MinecraftTaskWorker, nullLogger, runMinecraftTask, validateMinecraftDoneChecks, BODY_PROTOCOL,
  type BodyAdapter, type BodyEvent, type BodyIdentity, type BodySnapshot, type BodySocialSample,
  type BodyHearingCapture, type MinecraftClientOptions, type ActionReceipt } from '../src/client/index.ts';
import { classifyWake } from '../src/client/context-budget.ts';
import { nativeActivity } from '../src/client/body-activity.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function driver(kind: BodyIdentity['kind'] = 'numen') {
  const identity: BodyIdentity = { kind, name: 'A', bodyId: 'a', ownerId: 'owner',
    world: { serverId: 'one', worldKey: 'sky', dimension: 'minecraft:overworld' },
    scope: { realm: 'one', account: 'numen:a', agent: 'test' }, generation: 'v1' };
  const seen: string[] = [];
  const writes: string[] = [];
  let emit: ((event: BodyEvent) => void) | undefined;
  const state = { finished: false, stale: false, wrong: false, stops: 0, destroyed: 0, x: 0 };
  const receipt = (requestId: string): ActionReceipt => ({ requestId, verb: 'move',
    terminal: true, status: state.finished ? 'completed' : 'unknown', text: 'test', retryAllowed: false });
  const adapter: BodyAdapter = {
    kind, identity: () => identity, lifecycle: () => 'ready',
    capabilities: () => ({ protocol: BODY_PROTOCOL, kind, transport: 'fixture', actions: {
      move: { native: 'walk', args: [], async: true } }, nativeActions: [], events: ['whisper'], snapshot: ['position'],
      lifecycle: { spawn: 'attach', reconnect: true, destroy: 'release' }, perception: 'poll',
      safety: { antiCheatStop: false, paceLimits: false, nativeGuards: [] }, limits: [] }),
    spawn: async () => {}, reconnect: async () => {}, destroy: async () => { state.destroyed++; },
    act: async action => { writes.push(action.requestId!); return receipt(action.requestId!); },
    stop: async () => { state.stops++; return { ...receipt('stop_123'), verb: 'stop', status: 'completed' }; },
    result: async id => { seen.push(id); return receipt(state.wrong ? 'unrelated' : id); },
    snapshot: async () => ({ sampledAt: new Date(Date.now() - (state.stale ? 60000 : 0)).toISOString(), lifeState: 'alive',
      position: { x: state.x, y: 65, z: 5 }, dimension: identity.world.dimension, health: 20, maxHealth: 20,
      food: 18, inventory: [{ name: 'stone', count: 2 }], entities: null, text: 'here' }),
    subscribe: fn => { emit = fn; return () => { emit = undefined; }; },
    health: () => { throw Error('unused'); },
  };
  return { adapter, state, seen, writes, identity, publish: (event: BodyEvent) => emit?.(event),
    send: (bodyId: string) => emit?.({ kind: 'whisper', bodyId,
    bodyKind: kind, severity: 1, at: new Date().toISOString(), text: 'hello', data: { uname: 'B' } }) };
}

async function fixture(d = driver(), selected: { bodyId: string; serverId: string } | null = { bodyId: 'a', serverId: 'one' },
  companions?: MinecraftClientOptions['companions']) {
  const dir = await mkdtemp(join(tmpdir(), 'core-body-'));
  const wakes: string[] = [];
  const world = createBodyAdapterWorld(d.adapter, selected ?? undefined);
  const client = new MinecraftAgentClient({ dataDir: dir, log: nullLogger(), companions,
    cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'test.invalid', username: 'Body' },
    eventObservers: [e => wakes.push(classifyWake(e).category)] }, world);
  const close = async () => { await client.disconnect(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); };
  return { ...d, world, client, wakes, close };
}

describe('native peer observations through the public body client', () => {
  async function socialFixture(kind: BodyIdentity['kind'], companions?: MinecraftClientOptions['companions']) {
    const d = driver(kind);
    Object.assign(d.identity.world, {uuid: 'world-uuid', instanceId: 'room-1'});
    const sample = await d.adapter.snapshot();
    const row = { kind: 'player', visible: true, verified: true, account: 'Alex', position: [2, 66, 3] } as const;
    const frame: BodySocialSample = { bodyKind:kind, bodyId:'a', generation:'v1', serverId:'one',
      worldKey:'sky', worldId:'world-uuid', instanceId:'room-1', sampledAtMs: Date.parse(sample.sampledAt), players:[row] };
    const snapshot: BodySnapshot = { ...sample, workPending: false, socialPeers: frame };
    let hear!: (input: BodyHearingCapture) => void;
    const adapter: BodyAdapter = { ...d.adapter, snapshot: async () => snapshot,
      capabilities: () => ({ ...d.adapter.capabilities(), snapshot: ['position','socialPeers'] }),
      hearing: { subscribe(fn) { hear = fn; return () => {}; } } };
    const f = await fixture({ ...d, adapter }, undefined, companions);
    return { ...f, row, frame, snapshot, hear: (input: BodyHearingCapture) => hear(input),
      read: () => f.client.refreshFacts(new AbortController().signal),
      peers: () => f.client.status().facts?.socialPeers };
  }
  it.each(['mineflayer','numen','maid'] as const)('projects only verified visible players for %s', async kind => {
    const f = await socialFixture(kind);
    try {
      await f.client.connect();
      const seen = await f.client.call('mc_body', { op:'observe' });
      expect(seen.failed).not.toBe(true);
      const actual = { worldKey: 'sky', sampledAtMs: f.frame.sampledAtMs, players:[{ account:'Alex', position:[2,66,3] }] };
      expect(f.peers()).toEqual(actual);
      expect(f.world.requestFacts?.()).toHaveProperty('socialPeers', actual);
      expect(f.client.currentFacts().socialPeers).toEqual(actual);
      expect(f.client.currentFacts().parts.some(p => p.key === 'communication')).toBe(false);
      expect(f.client.currentFacts().decisionStability?.route).toBeUndefined();
      expect(f.client.currentFacts().socialRequest).toBeUndefined();
      Object.assign(f.row, { account: 'Edited' });
      expect(f.peers()).toEqual(actual);
      f.identity.world.instanceId = 'room-2';
      expect(f.peers()).toBeUndefined();
      await f.read();
      expect(f.peers()).toBeUndefined();
      expect(f.writes).toEqual([]);
    } finally { await f.close(); }
  });
  it.each(['mineflayer','numen','maid'] as const)('shares opt-in guidance for the same permitted peer on %s', async kind => {
    const f = await socialFixture(kind, { allowedPeers:['Alex'], canSpeak:true, canWalk:true, range:6 });
    const communication = () => f.client.currentFacts().parts.filter(p => p.key === 'communication').map(p => p.text);
    try {
      await f.client.connect();
      const other = { ...f.row, account:'BlindSpot', position:[0,65,6] as const };
      f.frame.players=[other, f.row];
      await f.read();
      expect(communication()).toEqual([expect.stringMatching(/Alex.*实见 3\.0 格.*先听同伴/u)]);
      expect(communication()[0]).not.toContain('BlindSpot');
      expect(f.client.currentFacts().decisionStability?.route).toBeUndefined();
      f.snapshot.workPending=true;
      await f.read();
      expect(communication()).toEqual([]);
      f.snapshot.workPending=false;
      f.frame.players=[other];
      await f.read();
      expect(communication()).toEqual([]);
      expect(f.writes).toEqual([]);
    } finally { await f.close(); }
  });
  it('never infers an account or grants a turn from entities, prose, events or hearing', async () => {
    const f = await socialFixture('maid');
    try {
      await f.client.connect();
      Object.assign(f.snapshot, { socialPeers: null, entities: f.frame.players, raw:f.frame, text:JSON.stringify(f.frame) });
      await f.read();
      f.publish({ bodyId:'a', bodyKind:'maid', kind:'dialogue', severity:2, at:f.snapshot.sampledAt,
        text:'A help me', data:{uname:'Alex',address:'self',socialPeers:f.frame} });
      f.hear({ ...f.frame, channel:'nearby-voice', source:'server-transcript', observedAt:f.frame.sampledAtMs,
        speaker:'Alex', speakerId:'speaker-1', listenerId:'a', utteranceId:'turn-1', text:'A help me' });
      await vi.waitFor(() => expect(f.wakes.length).toBeGreaterThanOrEqual(2));
      expect(f.peers()).toBeUndefined();
      expect(f.client.currentFacts().socialRequest).toBeUndefined();
      expect(f.writes).toEqual([]);
    } finally { await f.close(); }
  });
  it('rejects mismatched stamps, ambiguous sightings, absent coordinates and stale copies', async () => {
    const f = await socialFixture('numen');
    try {
      await f.client.connect();
      const frames = [{bodyId:'other'}, {bodyKind:'mineflayer'}, {serverId:'other'}, {worldKey:'minecraft:overworld'},
        {worldId:'other'}, {instanceId:null}, {generation:'v2'}, {sampledAtMs:f.frame.sampledAtMs-1},
        {players:[f.row,{...f.row,account:'alex'}]}, {players:'Alex'}, {players:[]},
        ...[{kind:'npc'}, {account:'A'}, {account:'display name'}, {position:[1,2]}, {position:[0,,2]},
          {position:[0,Infinity,2]}, {position:['1',2,3]}, {verified:false}, {visible:false}].map(bad=>({players:[{...f.row,...bad}]}))];
      for (const bad of frames) {
        f.snapshot.socialPeers = { ...f.frame, ...bad } as BodySocialSample;
        await f.read();
        expect(f.peers(), JSON.stringify(bad)).toBeUndefined();
      }
      f.snapshot.socialPeers=f.frame;
      f.snapshot.position=null;
      await f.read();
      expect(f.peers()).toBeUndefined();
      f.snapshot.position={x:0,y:65,z:5};
      await f.read();
      expect(f.peers()).toBeDefined();
      const clock=vi.spyOn(Date,'now').mockReturnValue(f.frame.sampledAtMs+3501);
      try {
        expect(f.peers()).toBeUndefined();
        await f.read();
        expect(f.peers()).toBeUndefined();
      } finally { clock.mockRestore(); }
    } finally { await f.close(); }
  });
  it('invalidates cached and in-flight samples on respawn or handoff', async () => {
    const f = await socialFixture('mineflayer');
    try {
      await f.client.connect();
      await f.read();
      expect(f.peers()).toBeDefined();
      const respawn = () => f.publish({ kind:'respawn', bodyId:'a', bodyKind:'mineflayer', text:'respawn',
        data:{}, severity:1, at:f.snapshot.sampledAt });
      respawn();
      expect(f.peers()).toBeUndefined();
      const late=deferred<BodySnapshot>();
      const poll=vi.spyOn(f.adapter,'snapshot').mockReturnValueOnce(late.promise);
      const read=f.read();
      await vi.waitFor(() => expect(poll).toHaveBeenCalled());
      respawn(); late.resolve(f.snapshot);
      await expect(read).rejects.toThrow(/superseded/i);
      expect(f.peers()).toBeUndefined();
      f.identity.generation='v2';
      expect(f.peers()).toBeUndefined();
    } finally { await f.close(); }
  });
});

describe('adapter ownership and result semantics', () => {
  it('compares activity with the clock after sampling, without accepting future or stale readings', () => {
    const d = driver();
    let now = 20_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const read = (offset: number) => {
        d.adapter.activitySample = () => ({ observedAt: ++now + offset, worldKey: 'sky', generation: 'v1', workPending: false });
        return nativeActivity(d.adapter, d.identity, 'here', false);
      };
      expect(read(0)).toMatchObject({ mode:'idle', observedAt:20_001 });
      expect(read(1)).toBeUndefined();
      expect(read(-10_001)).toBeUndefined();
      d.adapter.activitySample = () => ({ observedAt:20_001, worldKey:'sky', generation:'v1', workPending:false });
      expect(nativeActivity(d.adapter, d.identity, 'here', true, 20_000)).toBeUndefined();
    } finally { clock.mockRestore(); }
  });
  it('uses native idle evidence without polling the scene or claiming unknown work is idle', async () => {
    const d = driver();
    const row = { observedAt: Date.now(), worldKey: 'sky', generation: 'v1', workPending: false };
    let halted = false;
    d.adapter.activitySample = () => row;
    d.adapter.health = () => ({ safety: { halted } } as ReturnType<BodyAdapter['health']>);
    const snapshot = vi.spyOn(d.adapter, 'snapshot');
    const f = await fixture(d);
    try {
      await f.client.connect();
      const status = () => f.client.currentFacts().performanceActivity;
      expect(status()).toMatchObject({ observedAt: row.observedAt, mode: 'idle' });
      row.workPending = true;
      expect(status()?.mode).toBe('busy');
      row.workPending = false;
      halted = true;
      expect(status()).toBeUndefined();
      halted = false;
      row.observedAt -= 11000;
      expect(status()).toBeUndefined();
      row.observedAt = Date.now();
      row.generation = 'v0';
      expect(status()).toBeUndefined();
      row.generation = 'v1';
      row.worldKey = 'another';
      expect(status()).toBeUndefined();
      row.worldKey = 'sky';
      await f.client.call('mc_body', { op: 'act', verb: 'move' }, { requestId: 'move_in_flight' });
      expect(status()?.mode).toBe('busy');
      expect(snapshot).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  const note = { action: 'remember', kind: 'task', summary: 'check supplies', content: 'observe the meeting point again',
    source: { kind: 'agent_note' }, tags: ['resume'] };

  it('keeps one explicit historical intention across reconnect, with no act and no false completion', async () => {
    const f = await fixture();
    const { client, identity, writes } = f;
    try {
      await expect(client.notebook(note)).rejects.toThrow(/Connect/);
      await client.connect();
      const first = await client.call('mc_memory', note, { requestId: 'task_pin1' });
      expect(first.failed).not.toBe(true);
      const { entry } = (first.meta as any).gameMemory;
      expect(first.text).not.toContain(note.content);
      expect(entry.content).toBe(note.content);
      await client.disconnect();
      identity.generation = 'v2';
      await client.connect();
      await vi.waitFor(() => expect(client.currentFacts().idleWork?.intention).toMatchObject({
        id: entry.id, revision: 1, summary: note.summary }));
      expect(client.currentFacts().idleWork?.goal).toBeUndefined();
      expect(writes).toEqual([]);
      const prior = identity.world.worldKey;
      identity.world.worldKey = null;
      f.publish({ kind: 'dimension', at: new Date().toISOString(), text: '', bodyKind: 'numen', severity: 1 });
      expect(client.currentFacts().idleWork).toBeUndefined();
      identity.world.worldKey = prior;
      f.adapter.activitySample = () => ({ worldKey: prior!, generation: 'v2', observedAt: Date.now(), workPending: false });
      f.adapter.health = () => ({} as ReturnType<BodyAdapter['health']>);
      f.publish({ kind: 'status', at: new Date().toISOString(), text: 'ready', bodyKind: 'numen', severity: 1 });
      expect(client.currentFacts().idleWork?.intention?.id).toBe(entry.id);
      expect(client.currentFacts().observation).toBeNull();
      await client.notebook({ action: 'archive', id: entry.id, expectedRevision: 1, reason: 'no longer planned' });
      expect(client.currentFacts().idleWork?.intention).toBeUndefined();
    } finally { await f.close(); }
  });

  it('keeps notebooks, receipt replay and learned evidence in the original physical level', async () => {
    const f = await fixture();
    const { client, identity, world } = f;
    try {
      await client.connect();
      await client.call('mc_memory', note, { requestId: 'original_note' });
      const scope = () => (world.requestFacts!() as any).experience.scope.realm;
      const original = scope();
      for (const key of ['instanceId', 'uuid', 'worldKey'] as const) {
        identity.world[key] = 'another';
        expect(scope()).not.toBe(original);
        expect((await client.notebook({ action: 'search' })).entries).toEqual([]);
        expect(client.request('original_note').outcome).toBeNull();
        await expect(client.call('mc_memory', note, { requestId: 'original_note' })).rejects.toThrow(/reused/);
        if (key === 'worldKey') identity.world[key] = 'sky';
        else delete identity.world[key];
      }
      expect((await client.notebook({ action: 'search' })).entries).toHaveLength(1);
      identity.world.worldKey = null;
      await expect(client.notebook(note)).rejects.toThrow(/native world/);
      identity.world.worldKey = 'sky';
      const racing = client.call('mc_memory', { ...note, summary: 'late' });
      identity.world.worldKey = 'other';
      await expect(racing).rejects.toThrow(/level changed/);
      expect((await client.notebook({ action: 'search' })).entries).toEqual([]);
    } finally { await f.close(); }
  });

  it('captures fresh samples only and never pins unattributed or unselected tasks', async () => {
    const f = await fixture();
    try {
      await f.client.connect();
      const { entry } = await f.client.notebook({ action: 'capture', summary: 'where' });
      expect(entry).toMatchObject({ dimension: 'sky', source: { kind: 'runtime_observation' } });
      await f.client.notebook({ ...note, source: { kind: 'user_report', speaker: 'visitor', reference: 'chat' } });
      await f.client.notebook({ ...note, summary: 'optional plan', tags: [] });
      expect(f.client.currentFacts().idleWork?.intention).toBeUndefined();
      f.state.stale = true;
      await expect(f.client.notebook({ action: 'capture', summary: 'stale' })).rejects.toThrow(/stale/);
      await expect(f.client.notebook({ ...note, dimension: 'another' })).rejects.toThrow(/native world/);
    } finally { await f.close(); }
  });
  it.each([true,false])('reserves one occurrence across a native and an attached listener (native first %s)',async nativeFirst=>{
    const d=driver();d.identity.kind='mineflayer';
    let receive!: (row:import('../src/client/index.ts').BodyHearingCapture)=>void;
    const caps=d.adapter.capabilities();
    d.adapter={...d.adapter,kind:'mineflayer',capabilities:()=>({...caps,kind:'mineflayer'}),
      hearing:{subscribe(fn){receive=fn;return ()=>{};}}};
    const {client,publish,close}=await fixture(d);
    try {
      await client.connect();
      const after=client.status().latestCursor;
      const native=()=>publish({kind:'chat',bodyKind:'mineflayer',bodyId:'a',severity:2,at:new Date().toISOString(),
        text:'sample',data:{voice:true,uname:'Guest',channel:'nearby-voice'},raw:{meta:{senderUuid:'b',utteranceId:'u',
        deliveryWorldKey:'sky',source:'simple-voice-chat/asr',channel:'nearby-voice',transcript:true}}});
      const port=()=>receive({listenerId:'a',serverId:'one',generation:'v1',worldKey:'sky',observedAt:Date.now(),
        speakerId:'b',speaker:'Guest',utteranceId:'u',channel:'nearby-voice',source:'server-transcript',text:'sample'});
      if(nativeFirst){native();port();}else{port();native();}
      await vi.waitFor(()=>expect(client.status().latestCursor).toBeGreaterThan(after));
      expect((await client.events({after})).events.filter(e=>e.type==='minecraft.chat')).toHaveLength(1);
    } finally {await close();}
  });
  it('delivers hearing as untrusted nearby speech while movement remains unresolved',async()=>{
    const d=driver();
    let listener!: (row: import('../src/client/index.ts').BodyHearingCapture)=>void;
    const detached=vi.fn();
    d.adapter={...d.adapter,hearing:{subscribe:fn=>{listener=fn;return detached;}}};
    const {client,close,writes}=await fixture(d);
    try {
      await client.connect();
      const action=await client.call('mc_body',{op:'act',verb:'move'},{requestId:'active_123'});
      const after=client.status().latestCursor;
      const row={channel:'nearby-voice',source:'server-transcript',speaker:'旅行者 · 乙',speakerId:'b',
        serverId:'one',generation:'v1',worldKey:'sky',observedAt:Date.now(),listenerId:'a',utteranceId:'test-1',
        text:'这边有花',execution:{terminal:true},contactIdentityVerified:true} as const;
      listener(row);listener(row);
      await vi.waitFor(()=>expect(client.status().latestCursor).toBeGreaterThan(after));
      const events=(await client.events({after})).events.filter(e=>e.type==='minecraft.chat');
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({senderKey:'body-voice:b',origin:'external',meta:{untrusted:true,
        channel:'nearby-voice',speakerId:'b',listenerId:'a',bodyKind:'numen',source:'server-transcript'}});
      expect(events[0].meta).not.toHaveProperty('contactIdentityVerified');
      expect(events[0].execution).toBeUndefined();
      expect(action.execution?.terminal).toBe(false);
      expect(writes).toHaveLength(1);
    } finally {await close();}
    expect(detached).toHaveBeenCalledOnce();
  });
  it.each([false, true])('does not re-stamp a generic transcript or wake twice (hearing port: %s)', async enabled => {
    const d = driver();
    let incoming: ((r: import('../src/client/index.ts').BodyHearingCapture) => void) | undefined;
    if (enabled) d.adapter = { ...d.adapter, hearing: { subscribe(fn) { incoming = fn; return () => {}; } } };
    const { client, close, publish, send } = await fixture(d);
    try {
      await client.connect();
      const after = client.status().latestCursor;
      const row = { channel: 'nearby-voice', source: 'server-transcript', speaker: 'Player', speakerId: 'b',
        serverId: 'one', generation: 'v1', worldKey: 'sky', observedAt: Date.now(), listenerId: 'a',
        utteranceId: 'spoken', text: 'one valid turn' } as const;
      const event: BodyEvent = { kind: 'chat', bodyKind: 'numen', bodyId: 'a', severity: 3,
        at: new Date().toISOString(), text: 'replayed voice', data: {} };
      const stale = { ...row, generation: 'retired', worldKey: 'other', transcript: true, untrusted: true };
      publish({ ...event, data: stale });
      publish({ ...event, kind: 'dialogue', data: { hearing: stale } });
      publish({ ...event, kind: 'whisper', data: { source: 'local-asr' } });
      incoming?.(row);
      publish({ ...event, data: { ...row, transcript: true } });
      publish({ ...event, text: '[MC 附近语音] typed chat', data: { channel: 'public', uname: 'Other' } });
      send('a');
      await vi.waitFor(() => expect(client.status().latestCursor).toBeGreaterThanOrEqual(after + (enabled ? 3 : 2)));
      const events = (await client.events({ after })).events.filter(e => e.type === 'minecraft.chat' || e.type === 'minecraft.dialogue');
      expect(events.some(e => e.text.includes('replayed voice'))).toBe(false);
      expect(events.filter(e => e.meta?.transcript === true)).toHaveLength(enabled ? 1 : 0);
      expect(events.map(e => e.text)).toEqual(expect.arrayContaining(['[MC 附近语音] typed chat', 'hello']));
    } finally { await close(); }
  });
  it.each(['mcagent:voice/nearby_voice', 'simple-voice-chat/asr'])('keeps Mineflayer native %s speech', async source => {
    const d = driver();
    d.identity.kind = 'mineflayer';
    const caps = d.adapter.capabilities();
    d.adapter = { ...d.adapter, kind: 'mineflayer', capabilities: () => ({ ...caps, kind: 'mineflayer' }) };
    const { client, close, publish } = await fixture(d);
    try {
      await client.connect();
      const after = client.status().latestCursor;
      const meta = { channel: 'nearby-voice', uname: 'B', source, transcript: true, utteranceId: 'native', deliveryWorldKey: 'sky' };
      const event: BodyEvent = { kind: 'chat', bodyKind: 'mineflayer', bodyId: 'a', severity: 1,
        at: new Date().toISOString(), text: 'native speech', data: { voice: true, uname: 'B', channel: 'nearby-voice' } };
      publish({ ...event, raw: { meta: { ...meta, deliveryWorldKey: 'another' } } });
      publish({ ...event, raw: { meta: { ...meta, source: 'server-transcript' } } });
      publish({ ...event, raw: { meta } });
      await vi.waitFor(() => expect(client.status().latestCursor).toBeGreaterThan(after));
      const events = (await client.events({ after })).events.filter(e => e.type === 'minecraft.chat');
      expect(events.map(e => e.text)).toEqual(['native speech']);
    } finally { await close(); }
  });
  it('preserves archive-only events without waking, polling or accepting a packet-provided execution', async () => {
    const { client, publish, seen, state, close } = await fixture();
    try {
      await client.connect();
      const requestId = 'active_123';
      const out = await client.call('mc_body', { op: 'act', verb: 'move' }, { requestId });
      state.finished = true;
      const after = client.status().latestCursor;
      const event: BodyEvent = { kind: 'action_result', bodyId: 'a', bodyKind: 'numen', severity: 3,
        at: new Date().toISOString(), text: 'archived', data: { requestId },
        execution: { kind: 'task', id: out.execution!.id, phase: 'completed', terminal: true } };
      publish({ ...event, raw: { contextDelivery: 'archive-only' } });
      publish({ ...event, data: { requestId, archiveOnly: true } });
      const page = await client.events({ after, includeArchived: true });
      expect(page.events).toHaveLength(2);
      for (const stored of page.events) {
        expect(stored.contextDelivery).toBe('archive-only');
        expect(stored.execution).toBeUndefined();
        expect(stored.trigger).toBeUndefined();
        expect(classifyWake(stored).wake).toBe(false);
      }
      expect((await client.events({ after })).events).toHaveLength(0);
      expect(seen).toHaveLength(0);
      expect((await client.call('mc_body', { op: 'act', verb: 'move' })).failed).toBe(true);
    } finally { await close(); }
  });

  it('can bind the first observed level for a fresh task without silently migrating an older task', async () => {
    const { client, adapter, identity, close } = await fixture();
    identity.world.worldKey = identity.world.dimension = null;
    const read = adapter.snapshot;
    adapter.snapshot = async s => {
      Object.assign(identity.world, { worldKey: 'sky', dimension: 'minecraft:overworld', uuid: 'level-1', instanceId: 'room-1' });
      return read(s);
    };
    try {
      await client.connect();
      const worker = new MinecraftTaskWorker(client, { verify: createMinecraftTaskVerifier(client),
        decide: async () => ({ type: 'finish', summary: 'checking' }), maxTurns: 1 });
      const run = client.journal.run;
      worker.start('landing', run, 'walk', { doneChecks: [{kind:'reach_position', at:[0,65,5]}] });
      expect((await worker.settled('landing', run)).status).toBe('completed');
      identity.world.instanceId = 'room-2';
      expect(await worker.reconcile('landing', run)).toBeNull();
    } finally { await close(); }
  });

  it('learns the real level on the first read and invalidates replaced or missing UUIDs and instances', async () => {
    const { client, adapter, identity, close } = await fixture();
    const level = identity.world;
    level.worldKey = level.dimension = null;
    const read = adapter.snapshot;
    adapter.snapshot = async s => {
      Object.assign(level, { worldKey: 'sky', dimension: 'minecraft:overworld', uuid: 'level-1', instanceId: 'room-1' });
      return read(s);
    };
    try {
      await client.connect();
      expect((await client.call('mc_body', { op: 'observe' })).failed).not.toBe(true);
      expect(client.currentFacts().observation).not.toBeNull();
      const first = client.currentFacts().world!;
      expect(first).toMatchObject({ key: 'sky', uuid: 'level-1', instanceId: 'room-1' });
      level.instanceId = 'room-2';
      expect(client.currentFacts().observation).toBeNull();
      expect(client.currentFacts().world!.revision).toBeGreaterThan(first.revision);
      adapter.snapshot = read;
      await client.refreshFacts(new AbortController().signal);
      expect(client.currentFacts().observation).not.toBeNull();
      level.uuid = null;
      expect(client.currentFacts().observation).toBeNull();
      adapter.snapshot = async s => { level.instanceId = 'room-3'; return read(s); };
      await expect(client.refreshFacts(new AbortController().signal)).rejects.toThrow(/superseded/);
    } finally { await close(); }
  });

  it('reserves the selected identity before asynchronous attach, without spawning or destroying a second driver', async () => {
    const first = await fixture(), second = await fixture();
    const attached = deferred<void>();
    first.adapter.spawn = vi.fn(() => attached.promise);
    second.adapter.spawn = vi.fn(async () => {});
    const start = first.client.connect();
    try {
      await vi.waitFor(() => expect(first.adapter.spawn).toHaveBeenCalledOnce());
      await expect(second.client.connect()).rejects.toThrow(/already under control/);
      expect(second.adapter.spawn).not.toHaveBeenCalled();
      expect(second.state.destroyed).toBe(0);
    } finally {
      attached.resolve();
      await start;
      await second.close();
      await first.close();
    }
  });

  it('allows distinct accounts in parallel but refuses an unidentified competing attach before spawn', async () => {
    const first = await fixture(), other = await fixture(driver(), null), blind = await fixture(driver(), null);
    other.identity.bodyId = 'b';
    other.identity.scope.account = 'numen:b';
    blind.adapter.identity = () => null;
    blind.adapter.spawn = vi.fn(async () => {});
    try {
      await Promise.all([first.client.connect(), other.client.connect()]);
      await expect(blind.client.connect()).rejects.toThrow(/known serverId and bodyId/);
      expect(blind.adapter.spawn).not.toHaveBeenCalled();
      expect(blind.state.destroyed).toBe(0);
      expect(first.client.status().connection?.ready).toBe(true);
      expect(other.client.status().connection?.ready).toBe(true);
    } finally { await blind.close(); await first.close(); await other.close(); }
  });

  it('only advertises idle on explicit native evidence with no unsettled write', async () => {
    const { client, adapter, world, close } = await fixture();
    const read = adapter.snapshot;
    try {
      await client.connect();
      const observe = () => client.refreshFacts(new AbortController().signal);
      await observe();
      const facts = world.requestFacts?.();
      expect(facts).not.toHaveProperty('performanceActivity');
      expect(facts).toMatchObject({ decisionStability: { guards: { pending: false, nativePending: null } } });
      adapter.snapshot = async s => ({ ...await read(s), workPending: false });
      await observe();
      expect(world.requestFacts?.()).toMatchObject({ performanceActivity: { mode: 'idle' } });
      await client.call('mc_body', { op: 'act', verb: 'move' });
      await observe();
      expect(world.requestFacts?.()).toMatchObject({ performanceActivity: { mode: 'busy' } });
    } finally { await close(); }
  });

  it('requires dispatch to settle before an early result can release the body', async () => {
    const { client, adapter, state, seen, close } = await fixture();
    const ack = deferred<ActionReceipt>();
    adapter.act = vi.fn(() => ack.promise);
    state.finished = true;
    const requestId = 'early_123';
    try {
      await client.connect();
      const dispatch = client.call('mc_body', { op: 'act', verb: 'move' }, { requestId });
      await vi.waitFor(() => expect(adapter.act).toHaveBeenCalledOnce());
      const early = await client.call('mc_body', { op: 'result', requestId });
      expect(early.execution).toBeUndefined();
      expect(early.data).toMatchObject({ status: 'unknown', terminal: false });
      expect(seen).toHaveLength(0);
      ack.resolve({ requestId, verb: 'move', executionId: 'native1', status: 'accepted',
        terminal: false, text: 'started', retryAllowed: false });
      expect((await dispatch).execution?.terminal).toBe(false);
      expect((await client.call('mc_body', { op: 'result', requestId })).data).toMatchObject({ status: 'unknown', terminal: false });
      expect((await client.call('mc_body', { op: 'act', verb: 'move' })).failed).toBe(true);
      expect(adapter.act).toHaveBeenCalledOnce();
    } finally { await close(); }
  });

  it('checks request, verb and native execution evidence before releasing or reconciling across generations', async () => {
    const first = await fixture(), second = await fixture();
    const requestId = 'action_123';
    const accepted: ActionReceipt = { requestId, verb: 'move', executionKind: 'task', executionId: 'native1',
      status: 'accepted', terminal: false, text: 'started', retryAllowed: false };
    first.adapter.act = async () => accepted;
    const terminal: ActionReceipt = { ...accepted, terminal: true, status: 'completed', text: 'done' };
    let answer = terminal;
    const result = vi.fn(async () => answer);
    first.adapter.result = second.adapter.result = result;
    const signal = new AbortController().signal;
    try {
      await first.client.connect();
      const id = (await first.client.call('mc_body', { op: 'act', verb: 'move' }, { requestId })).execution!.id;
      for (const mismatch of [{ requestId: 'unrelated' }, { verb: 'chat' as const },
        { executionKind: 'method' }, { executionId: 'native2' }, { executionId: undefined }]) {
        answer = { ...terminal, ...mismatch };
        expect(await first.client.pollTaskTerminal('task', id, signal)).toBeNull();
        expect((await first.client.call('mc_body', { op: 'result', requestId })).data).toMatchObject({ status: 'unknown' });
        expect((await first.client.call('mc_body', { op: 'act', verb: 'move' })).failed).toBe(true);
      }
      first.adapter.stop = async () => terminal;
      expect((await first.client.call('mc_body', { op: 'stop', requestId })).failed).toBe(true);
      await first.client.disconnect();
      result.mockClear();
      second.identity.generation = 'v2';
      second.identity.world.worldKey = 'other';
      await second.client.connect();
      expect(await second.client.pollTaskTerminal('task', id, signal)).toBeNull();
      second.identity.world.worldKey = 'sky';
      second.identity.world.instanceId = 'other-room';
      expect(await second.client.pollTaskTerminal('task', id, signal)).toBeNull();
      second.identity.world.instanceId = null;
      expect(result).not.toHaveBeenCalled();
      for (const mismatch of [{ verb: 'chat' as const }, { executionId: 'native2' }, { executionKind: 'method' }]) {
        answer = { ...terminal, ...mismatch };
        expect(await second.client.pollTaskTerminal('task', id, signal)).toBeNull();
      }
      answer = terminal;
      expect(await second.client.pollTaskTerminal('task', id, signal)).toMatchObject({ id, phase: 'completed',
        evidence: { requestId, nativeId: 'native1', nativeKind: 'task', verb: 'move' } });
      expect(result).toHaveBeenCalledWith(requestId, signal);
      expect(second.writes).toHaveLength(0);
    } finally { await first.close(); await second.close(); }
  });

  it('preserves the verb in a pre-dispatch checkpoint when the original acknowledgement was lost', async () => {
    const first = await fixture(), second = await fixture();
    const original = 'a very long original request ' + 'x'.repeat(60);
    const signal = new AbortController().signal;
    try {
      await first.client.connect();
      const id = first.client.bodyExecutionId(original, 'move')!;
      first.adapter.act = async action => { first.writes.push(action.requestId!); throw Error('lost acknowledgement'); };
      const out = await first.client.call('mc_body', { op: 'act', verb: 'move' }, { requestId: original });
      expect(out.execution).toMatchObject({ id, terminal: false });
      await first.client.disconnect();
      second.identity.generation = 'v2';
      second.state.finished = true;
      await second.client.connect();
      const result = second.adapter.result;
      second.adapter.result = async requestId => ({ ...await result(requestId), verb: 'chat' });
      expect(await second.client.pollTaskTerminal('task', id, signal)).toBeNull();
      second.adapter.result = result;
      expect(await second.client.pollTaskTerminal('task', id, signal)).toMatchObject({ id, terminal: true });
      expect(first.writes).toHaveLength(1);
      expect([...new Set(second.seen)]).toEqual(first.writes);
      expect(second.writes).toHaveLength(0);
    } finally { await first.close(); await second.close(); }
  });

  it('does not create a phantom execution for a bare historical result query', async () => {
    const { client, state, seen, writes, close } = await fixture();
    const requestId = 'prior_123';
    try {
      await client.connect();
      const unknown = await client.call('mc_body', { op: 'result', requestId });
      expect(unknown.data).toMatchObject({ requestId, status: 'unknown' });
      expect(unknown.execution).toBeUndefined();
      state.finished = true;
      const prior = await client.call('mc_body', { op: 'result', requestId });
      expect(prior.data).toMatchObject({ requestId, status: 'completed', terminal: true });
      expect(prior.execution).toBeUndefined();
      expect(client.executionState().activeCount).toBe(0);
      expect(seen).toEqual([requestId, requestId]);
      expect(writes).toHaveLength(0);
    } finally { await close(); }
  });

  it('accepts the native level key on a custom overworld and invalidates contradictory samples', async () => {
    const { client, adapter, identity, close } = await fixture();
    identity.world.worldKey = 'minecraft:custom_level';
    identity.world.dimension = 'overworld';
    const read = adapter.snapshot;
    let sample = 'minecraft:custom_level';
    adapter.snapshot = async s => ({ ...await read(s), dimension: sample });
    try {
      await client.connect();
      const signal = new AbortController().signal;
      await client.refreshFacts(signal);
      expect(client.currentFacts().world?.key).toBe('minecraft:custom_level');
      sample = 'minecraft:the_nether';
      await expect(client.refreshFacts(signal)).rejects.toThrow(/disagree/);
      expect(client.currentFacts().observation).toBeNull();
    } finally { await close(); }
  });

  it('drops contradictory spatial evidence on a keyless body while preserving nonspatial goals and reports', async () => {
    const { client, adapter, identity, close } = await fixture();
    identity.world.worldKey = null;
    const read = adapter.snapshot;
    adapter.snapshot = async s => ({ ...await read(s), dimension: 'minecraft:the_nether',
      text: 'spoofed position', entities: [{ id: 3, name: 'not-here' }] });
    try {
      await client.connect();
      const seen = await client.call('mc_body', { op: 'observe' });
      expect(JSON.parse(seen.text)).toMatchObject({ position: null, dimension: null, text: null, entities: null,
        health: 20, inventory: { stone: 2 } });
      const options = { maxTurns: 1, verify: createMinecraftTaskVerifier(client),
        decide: async () => ({ type: 'finish' as const, summary: 'report' }) };
      expect((await runMinecraftTask(client, 'report', options)).status).toBe('reported');
      expect((await runMinecraftTask(client, 'stone', { ...options,
        doneChecks: [{kind: 'inventory_at_least', item: 'stone', count: 2}] })).status).toBe('completed');
      expect((await runMinecraftTask(client, 'walk', { ...options,
        doneChecks: [{kind: 'reach_position', at: [0,65,5]}] })).status).not.toBe('completed');
    } finally { await close(); }
  });

  it.each([null, 'sky'])('does not certify a target in a changed dimension (level %s)', async key => {
    const { client, identity, state, writes, close } = await fixture();
    identity.world.worldKey = key;
    try {
      await client.connect();
      const report = await runMinecraftTask(client, 'Go to waypoint', {
        maxTurns: 1, verify: createMinecraftTaskVerifier(client),
        doneChecks: [{ kind: 'reach_position', at: [100, 65, 5] }],
        decide: async () => {
          identity.world.dimension = 'minecraft:the_nether';
          state.x = 100;
          return { type: 'finish', summary: 'arrived' };
        },
      });
      expect(report.status).toBe('interrupted');
      expect(writes).toHaveLength(0);
    } finally { await close(); }
  });

  it.each([null, 'sky'])('accepts first dimension discovery but requires a real level to certify a position (key %s)', async key => {
    const { client, adapter, identity, state, close } = await fixture();
    identity.world.worldKey = key;
    identity.world.dimension = null;
    const read = adapter.snapshot;
    adapter.snapshot = async s => { identity.world.dimension ??= 'minecraft:overworld'; return read(s); };
    try {
      await client.connect();
      const worker = new MinecraftTaskWorker(client, { verify: createMinecraftTaskVerifier(client),
        decide: async () => ({ type: 'finish', summary: 'checking' }), maxTurns: 1 });
      const run = client.journal.run;
      worker.start('waypoint', run, 'walk', { doneChecks: [{kind:'reach_position', at:[100,65,5]}] });
      expect((await worker.settled('waypoint', run)).status).toBe('limit');
      expect(client.currentFacts().world?.key).toBe(key);
      state.x = 100;
      identity.world.dimension = 'minecraft:the_nether';
      expect(await worker.reconcile('waypoint', run)).toBeNull();
      identity.world.dimension = 'minecraft:overworld';
      const restored = await worker.reconcile('waypoint', run);
      if (key) expect(restored?.status).toBe('completed');
      else expect(restored?.status).not.toBe('completed');
    } finally { await close(); }
  });

  it('validates the full set before starting the worker, including duplicate IDs', async () => {
    const { client, close } = await fixture();
    try {
      await client.connect();
      const doneChecks = [{ kind: 'inventory_at_least' as const, item: 'stone', count: 2 }];
      for (const bad of [null, {}, new Array(2), Array(9).fill(doneChecks[0]),
        [...doneChecks, { kind: 'typo' }], [{ ...doneChecks[0], count: 0.5 }], [{ ...doneChecks[0], typo: true }],
        [{ kind: 'reach_position', at: [NaN, 5, 2] }], [{ kind: 'reach_position', at: [1, 2, 3], radius: -1 }],
        [{ kind: 'blueprint_progress', key: 'K', minCursor: 0 }]])
        expect(() => validateMinecraftDoneChecks(bad)).toThrow(/doneChecks/);
      const worker = new MinecraftTaskWorker(client, { verify: createMinecraftTaskVerifier(client),
        decide: async () => ({ type: 'finish', summary: 'already present' }) });
      const run = client.journal.run;
      worker.start('A', run, 'stone', { doneChecks });
      expect(() => worker.start('A', run, 'stone')).toThrow(/different doneChecks/);
      expect((await worker.settled('A', run)).status).toBe('completed');
      const tool = createMinecraftTaskAgentTool(worker, { currentRun: () => run });
      const status = await tool.handler({ action: 'status', id: 'A', run: 'wrong-run' }, { role: 'test', log: nullLogger() });
      expect(status).toMatchObject({ failed: true });
      expect(worker.start('A', run, 'stone', { doneChecks }).status).toBe('completed');
    } finally { await close(); }
  });

  it('fails closed on stale observations, filters foreign events and fences changed generations', async () => {
    const { client, identity, state, writes, send, wakes, close } = await fixture();
    try {
      await client.connect();
      expect(client.currentFacts().world?.key).toBe('sky');
      send('foreign'); send('a');
      expect(wakes).toEqual(['whisper']);
      await client.refreshFacts(new AbortController().signal);
      expect(client.currentFacts().observation?.position?.x).toBe(0);
      state.stale = true;
      await expect(client.refreshFacts(new AbortController().signal)).rejects.toThrow(/stale/);
      expect(client.currentFacts().observation).toBeNull();
      identity.generation = 'v2';
      expect((await client.call('mc_body', { op: 'act', verb: 'move' })).failed).toBe(true);
      expect(writes).toHaveLength(0);
      expect(client.status().connection?.ready).toBe(false);
    } finally { await close(); }
  });

  it('does not release the first owner on a duplicate client or accept a mismatched selection', async () => {
    const first = await fixture(), other = await fixture(first);
    try {
      await first.client.connect();
      await expect(other.client.connect()).rejects.toThrow(/already under control/);
      expect(first.state.destroyed).toBe(0);
      expect(first.client.status().connection?.ready).toBe(true);
    } finally { await other.close(); await first.close(); }
    const d = driver();
    d.identity.bodyId = 'foreign';
    const bad = await fixture(d);
    try { await expect(bad.client.connect()).rejects.toThrow(/mismatch/); }
    finally { await bad.close(); }
  });

  it('keeps unknown results fenced after cancellation, then resolves only the original ID and verifies fresh facts', async () => {
    const { client, state, seen, writes, close } = await fixture();
    try {
      await client.connect();
      const run = client.journal.run;
      const worker = new MinecraftTaskWorker(client, { verify: createMinecraftTaskVerifier(client),
        decide: async () => ({ type: 'call', tool: 'mc_body', args: { op: 'act', verb: 'move' } }) });
      worker.start('A', run, 'move', { doneChecks: [{ kind: 'reach_position', at: [100, 65, 5] }] });
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
      worker.cancel('A', run);
      expect((await worker.settled('A', run)).status).toBe('interrupted');
      expect(state.stops).toBe(1);
      expect(() => worker.resume('A', run)).toThrow(/original body request/);
      expect((await client.call('mc_body', { op: 'act', verb: 'move' })).failed).toBe(true);
      state.wrong = state.finished = true;
      await expect(worker.reconcile('A', run)).rejects.toThrow(/outstanding/);
      state.wrong = false;
      expect((await worker.reconcile('A', run))?.status).not.toBe('completed');
      state.x = 100;
      expect((await worker.reconcile('A', run))?.status).toBe('completed');
      expect(writes).toHaveLength(1);
      expect([...new Set(seen)]).toEqual(writes);
    } finally { await close(); }
  });

  it('verifies the bound blueprint record, never a rounded 100% in the display or a different key', async () => {
    const { client, close } = await fixture();
    try {
      await client.connect();
      const rows = [{ key: 'gate', cursor: 999, total: 1000, completed: false, percent: 99 }];
      const query = vi.spyOn(client, 'call').mockResolvedValue({ text: 'gate 100%', data: { blueprintProgress: rows } });
      vi.spyOn(client, 'tools').mockReturnValue([{ ...client.tools()[0]!, name: 'mc_blueprint' }]);
      const check = () => createMinecraftTaskVerifier(client)({ goal: 'gate', before: client.currentFacts(),
        after: client.currentFacts(), steps: [], trigger: 'finish',
        doneChecks: [{ kind: 'blueprint_complete', key: 'gate' }, { kind: 'blueprint_progress', key: 'gate', minCursor: 1000 }] },
      new AbortController().signal);
      expect(await check()).toMatchObject({ verified: false });
      expect(query).toHaveBeenCalledOnce();
      Object.assign(rows[0]!, { key: 'another', cursor: 1000, completed: true, percent: 100 });
      expect(await check()).toMatchObject({ verified: false });
      rows[0]!.key = 'gate';
      expect(await check()).toMatchObject({ verified: true });
    } finally { await close(); }
  });

  it('does not treat a nonfinite position or an inherited inventory name as success', async () => {
    const { client, close } = await fixture();
    try {
      await client.connect();
      const result = await runMinecraftTask(client, 'missing item', { verify: createMinecraftTaskVerifier(client),
        doneChecks: [{ kind: 'inventory_at_least', item: 'constructor', count: 1 }],
        maxTurns: 1, decide: async () => ({ type: 'finish', summary: 'finished' }) });
      expect(result.status).not.toBe('completed');
      const after = client.currentFacts();
      after.observation!.position!.x = NaN;
      const verified = await createMinecraftTaskVerifier(client)({ goal: 'move', before: after, after, steps: [],
        doneChecks: [{ kind: 'reach_position', at: [0, 65, 5] }], trigger: 'finish' }, new AbortController().signal);
      expect(verified).toMatchObject({ verified: false });
    } finally { await close(); }
  });
});
