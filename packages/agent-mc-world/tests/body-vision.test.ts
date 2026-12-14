import { describe, expect, it, vi } from 'vitest';
import { BODY_PROTOCOL, createBodyAdapterWorld, nullLogger,
  type BodyAdapter, type BodyIdentity, type BodyEvent, type BodyVisionFrame, type BodyVisionPort } from '../src/client/index.ts';
import type { WorldHost } from '../src/contracts/host.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
function fixture(kind: BodyIdentity['kind'] = 'maid', enabled = true) {
  const id: BodyIdentity = { kind, bodyId: 'companion', name: null, ownerId: 'owner', generation: 'join1',
    scope: { realm: 'realm', account: 'id', agent: 'agent' },
    world: { serverId: 'one', worldKey: 'native:one', dimension: 'overworld', uuid: 'uuid', instanceId: 'run1' } };
  const frame = (): BodyVisionFrame => ({ bodyId: 'companion', bodyKind: kind, generation: 'join1', serverId: 'one',
    worldKey: 'native:one', worldId: 'uuid', instanceId: 'run1', mode: 'first', png, observedAt: Date.now() });
  const capture = vi.fn<BodyVisionPort['capture']>(async mode => ({ ...frame(), mode }));
  let emit!: (event: BodyEvent) => void;
  const adapter = { kind, identity: () => id, lifecycle: () => 'ready', act: vi.fn(),
    capabilities: () => ({ protocol: BODY_PROTOCOL, kind, actions: {}, nativeActions: [] }),
    spawn: async () => {}, destroy: async () => {}, subscribe(fn: typeof emit) { emit = fn; return () => {}; },
    vision: enabled ? { modes: ['first', 'third'], capture } : undefined } as unknown as BodyAdapter;
  const world = createBodyAdapterWorld(adapter);
  const log = nullLogger();
  const pushEvent = vi.fn(async () => ({}));
  const start = (reviewMinecraftScene?: WorldHost['reviewMinecraftScene'], images = true) =>
    world.start({ log, modelFacts: { accepts: () => images }, reviewMinecraftScene, pushEvent } as unknown as WorldHost);
  const view = () => world.tools().find(t => t.name === 'mc_review_view');
  return { id, frame, adapter, capture, world, start, view, pushEvent,
    transition: () => emit({ kind: 'dimension', at: new Date().toISOString(), bodyKind: kind, severity: 0, text: 'world changed' }),
    call: (args = {}) => view()!.handler(args, { log, role: 'host' }) };
}

describe('body-bound visual evidence', () => {
  it('only advertises a trusted port, then crops the catalogue to host and native level capabilities', async () => {
    expect(fixture('maid', false).view()).toBeUndefined();
    const f = fixture();
    expect(f.view()?.parameters).toMatchObject({ properties: { mode: { enum: ['first','third'] } } });
    await f.start(undefined, false);
    try { expect(f.view()).toBeUndefined(); } finally { await f.world.stop(); }
    f.id.world.worldKey = null;
    await f.start();
    try {
      expect(f.view()).toBeUndefined();
      f.id.world.worldKey = '*';
      expect(f.view()).toBeUndefined();
      expect(f.capture).not.toHaveBeenCalled();
    } finally { await f.world.stop(); }
  });

  it.each(['numen','maid','mineflayer'] as const)('delivers only a fresh %s PNG, without a body action or arbitrary camera input', async kind => {
    const f = fixture(kind);
    await f.start();
    try {
      for (const arg of [{ mode:'godview' }, { godview: { target:[1,2,3] } }, { url: 'https://example.invalid' },
        { path:'local.png' }, { bodyId:'other' }, { purpose:'prebuild_review' }]) {
        expect(await f.call(arg)).toMatchObject({ failed:true });
      }
      expect(f.capture).not.toHaveBeenCalled();
      expect(await f.call({ mode:'third' })).toMatchObject({ blobs:[{ mime:'image/png', bytes:png }], data:{ mode:'third' } });
      expect(f.capture).toHaveBeenCalledWith('third',expect.any(AbortSignal));
      expect(f.adapter.act).not.toHaveBeenCalled();
      for (const override of [{ bodyKind:'villager' }, { bodyId:'other' }, { serverId:'another' }, { generation:'join2' },
        { worldKey:'native:two' }, { worldId:'other' }, { instanceId:'other' }, { mode:'third' },
        { observedAt:0 }, { observedAt:Date.now()+60000 }, { png: Buffer.from('not an image') },
        { png:Buffer.alloc(1024*1024+1) }]) {
        f.capture.mockImplementationOnce(async () => ({ ...f.frame(), ...override } as BodyVisionFrame));
        const result = await f.call();
        expect(result).toMatchObject({ failed:true });
        expect(result).not.toHaveProperty('blobs');
      }
    } finally { await f.world.stop(); }
  });

  it('releases a direct capture on level change even if the driver ignores its signal', async () => {
    const f = fixture();
    const pending = Promise.withResolvers<BodyVisionFrame>();
    f.capture.mockReturnValueOnce(pending.promise);
    await f.start();
    try {
      const old = f.call();
      f.transition();
      expect(await old).toMatchObject({ failed:true });
      expect(await f.call()).toMatchObject({ blobs:[{ mime:'image/png' }] });
      pending.resolve(f.frame());
      await new Promise(resolve => setImmediate(resolve));
      expect(f.pushEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type:'minecraft.analysis' }),expect.anything());
    } finally { await f.world.stop(); }
  });

  it('reuses one native review job and reports a terminal analysis separately from acceptance', async () => {
    const f = fixture();
    const review = vi.fn(async () => 'A roof is visible.');
    await f.start(review, false);
    try {
      const args = { focus:'roof', purpose:'build_critique' };
      const first = await f.call(args);
      const repeat = await f.call(args);
      expect(first).toMatchObject({ data: { status:'accepted', kind:'view' } });
      expect(repeat).toMatchObject({ data: { jobId:(first as any).data.jobId } });
      await vi.waitFor(() => expect(f.pushEvent).toHaveBeenCalledOnce());
      expect(f.pushEvent).toHaveBeenCalledWith(expect.objectContaining({ type:'minecraft.analysis',
        meta:{ analysis:expect.objectContaining({ jobId:(first as any).data.jobId, status:'completed',
          text:expect.stringContaining('A roof') }) } }), expect.anything());
      expect(review).toHaveBeenCalledWith({ kind:'view', mode:'first', png, ...args },expect.any(AbortSignal));
      expect(f.capture).toHaveBeenCalledOnce();
    } finally { await f.world.stop(); }
  });

  it('drops crossed worlds before inference, including a same-key round trip and a late driver error', async () => {
    const f = fixture();
    const review = vi.fn(async () => 'wrong view');
    const pending = Promise.withResolvers<BodyVisionFrame>();
    f.capture.mockReturnValueOnce(pending.promise);
    await f.start(review);
    try {
      await f.call();
      await vi.waitFor(() => expect(f.capture).toHaveBeenCalledOnce());
      f.transition();
      expect(f.capture.mock.calls[0]![1].aborted).toBe(true);
      pending.reject(Error('old frame'));
      await new Promise(resolve => setImmediate(resolve));
      expect(review).not.toHaveBeenCalled();
      expect(f.pushEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type:'minecraft.analysis' }),expect.anything());
    } finally { await f.world.stop(); }
  });

  it.each(['level','generation','stop'])('drops a stale review on %s change', async change => {
    const f = fixture();
    const pending = Promise.withResolvers<string>();
    const review = vi.fn(() => pending.promise);
    await f.start(review);
    try {
      await f.call();
      await vi.waitFor(() => expect(review).toHaveBeenCalledOnce());
      if (change === 'level') f.id.world.worldKey = 'native:two';
      if (change === 'generation') f.id.generation = 'join2';
      if (change === 'stop') await f.world.stop();
      pending.resolve('wrong body');
      await new Promise(resolve => setImmediate(resolve));
      expect(f.pushEvent).not.toHaveBeenCalled();
    } finally { await f.world.stop(); }
  });
});
