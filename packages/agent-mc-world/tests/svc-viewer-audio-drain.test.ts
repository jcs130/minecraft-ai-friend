import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimpleVoiceChatResult } from '../src/simple-voice-chat.ts';
import { SvcViewerAudio, type SvcBroadcastMirrorEvent, type ViewerSvcFrame } from '../core/svc-viewer-audio.ts';

const config = { url: 'http://127.0.0.1:25280', agent: 'sample' };
const receipt = (requestId: string, frames = 1): SimpleVoiceChatResult =>
  ({ requestId, frames, state: 'sent', transport: 'simple-voice-chat', recipientHeard: 'unknown' });

function floor(available = true) {
  let granted = available, owner: string | undefined;
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: URL, request: RequestInit) => {
    const { id } = JSON.parse(String(request.body));
    calls.push(url.pathname);
    if (url.pathname === '/v1/release') {
      if (owner === id) owner = undefined;
      return Response.json({ ok: true });
    }
    if (granted && !owner) owner = id;
    return Response.json({ id, state: owner === id ? 'granted' : 'queued' });
  }));
  return { calls, grant: () => { granted = true; }, get owner() { return owner; } };
}

function packet(requestId: string, sequence = '0', ended = false) {
  return { kind: 'outgoing' as const, requestId, sequence, ended, opus: ended ? Buffer.alloc(0) : Buffer.of(12) };
}

function complete(audio: SvcViewerAudio, requestId: string) {
  const finish = audio.beginNativeSend(requestId);
  audio.publish(packet(requestId));
  audio.publish(packet(requestId, '1', true));
  finish(receipt(requestId));
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('broadcast-only SVC floor', () => {
  it('starts only a complete successful native mirror, preserves live peers and waits for the final renderer proof', async () => {
    const service = floor(false), ack = Promise.withResolvers<void>();
    const audio = new SvcViewerAudio({ speechFloor: () => config });
    const legacy: ViewerSvcFrame[] = [], live: ViewerSvcFrame[] = [];
    const drain = vi.fn(() => ack.promise);
    audio.subscribe(frame => { if (frame) legacy.push(frame); });
    audio.subscribe(frame => { if (frame) live.push(frame); }, drain);
    const finish = audio.beginNativeSend('voice');
    const first = packet('voice');
    audio.publish(first);
    first.opus[0] = 33;
    audio.publish(packet('voice', '1', true));
    expect(service.calls).toEqual([]);
    expect(live).toEqual([]);
    finish(receipt('voice'));
    await vi.waitFor(() => expect(service.calls).toContain('/v1/acquire'));
    expect(live).toEqual([]);
    audio.publish({ kind: 'incoming', speakerUuid: 'speaker', channelUuid: 'public', distance: 1,
      sequence: '1', ended: false, opus: Buffer.of(7) });
    expect(legacy.map(frame => frame.self)).toEqual([false]);
    expect(live.map(frame => frame.self)).toEqual([false]);

    service.grant();
    await vi.waitFor(() => expect(drain).toHaveBeenCalledOnce());
    const own = live.filter(frame => frame.self);
    expect(own.map(frame => [frame.sequence, frame.ended, frame.opus[0]])).toEqual([[0, false, 12], [1, true, undefined]]);
    expect(legacy.every(frame => !frame.self)).toBe(true);
    expect(service.owner).toBeDefined();
    expect(service.calls).not.toContain('/v1/release');
    expect(drain).toHaveBeenCalledWith(own[0]!.stream);
    ack.resolve();
    await audio.settled();
    expect(service.calls.at(-1)).toBe('/v1/release');
  });

  it('does not request the floor for incomplete or cancelled native taps or a legacy-only viewer', async () => {
    const service = floor(), mirrorReceipt = vi.fn();
    const audio = new SvcViewerAudio({ speechFloor: () => config, mirrorReceipt });
    const write = vi.fn();
    audio.subscribe(write);
    complete(audio, 'no-ack');
    await audio.settled();
    expect(mirrorReceipt).not.toHaveBeenCalled();
    expect(service.calls).toEqual([]);

    audio.subscribe(write, async () => {});
    const missing = audio.beginNativeSend('missing');
    audio.publish(packet('missing'));
    audio.publish(packet('missing', '2', true));
    missing(receipt('missing', 2));
    const cancelled = audio.beginNativeSend('cancelled');
    audio.publish(packet('cancelled'));
    cancelled({ ...receipt('cancelled'), state: 'cancelled' });
    await audio.settled();
    expect(service.calls).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    expect(mirrorReceipt.mock.calls.map(([row]) => row.reason)).toEqual(['native-monitor-incomplete', 'native-send-incomplete']);
  });

  it.each(['expired', 'connection-changed'])('drops a waiting clip when it is %s without rendering any audio', async reason => {
    const service = floor(false);
    const mirrorReceipt = vi.fn();
    const audio = new SvcViewerAudio({ speechFloor: () => config, mirrorReceipt });
    const output: ViewerSvcFrame[] = [];
    audio.subscribe(frame => { if (frame) output.push(frame); }, async () => {});
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    complete(audio, 'waiting');
    await vi.waitFor(() => expect(service.calls).toEqual(['/v1/acquire']));
    if (reason === 'expired') clock.mockReturnValue(21_000);
    else audio.reset();
    service.grant();
    await audio.settled();
    expect(output).toEqual([]);
    expect(service.calls.at(-1)).toBe('/v1/release');
    expect(mirrorReceipt).toHaveBeenLastCalledWith({ requestId: 'waiting', state: 'dropped', reason });
  });

  it('keeps only a small pending queue and does not expire a clip already granted', async () => {
    const service = floor();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const firstAck = Promise.withResolvers<void>();
    const events: SvcBroadcastMirrorEvent[] = [];
    const output: ViewerSvcFrame[] = [];
    const firstId = Promise.withResolvers<number>();
    const audio = new SvcViewerAudio({ speechFloor: () => config, mirrorReceipt: event => events.push(event) });
    audio.subscribe(frame => {
      if (!frame) return;
      output.push(frame);
      if (output.length === 1) {
        firstId.resolve(frame.stream);
        clock.mockReturnValue(25_000);
      }
    }, async stream => { if (stream === await firstId.promise) await firstAck.promise; });
    complete(audio, 'audible');
    await vi.waitFor(() => expect(output).toHaveLength(2));
    expect(output.at(-1)?.ended).toBe(true);
    expect(service.owner).toBeDefined();
    complete(audio, 'discard-oldest');
    complete(audio, 'next');
    complete(audio, 'last');
    firstAck.resolve();
    await audio.settled();
    expect(events.filter(row => row.state === 'played').map(row => row.requestId)).toEqual(['audible', 'next', 'last']);
    expect(events.filter(row => row.state === 'dropped')).toEqual([
      { requestId: 'discard-oldest', state: 'dropped', reason: 'queue-full' },
    ]);
  });
});

it('delegates complete speech to the browser clock and waits for real playback before release', async () => {
  const f = floor(), audio = new SvcViewerAudio({ speechFloor: () => config });
  const done = Promise.withResolvers<boolean>(), clip = vi.fn(() => done.promise), frame = vi.fn(), drain = vi.fn();
  audio.subscribe(frame, drain, clip);
  const finish = audio.beginNativeSend('sample');
  audio.publish(packet('sample')); audio.publish(packet('sample','1')); audio.publish(packet('sample','2',true));
  finish(receipt('sample', 2));
  await vi.waitFor(() => expect(clip).toHaveBeenCalledOnce());
  expect(clip).toHaveBeenCalledWith(1, Buffer.from([1,0,12,1,0,12]), 2, expect.any(AbortSignal));
  expect(f.owner).toBeTruthy();
  expect(frame).not.toHaveBeenCalled();
  expect(drain).not.toHaveBeenCalled();
  done.resolve(true);
  await audio.settled();
  expect(f.owner).toBeUndefined();
  expect(audio.stats()).toMatchObject({selfFrames:2,completedMirrors:1,droppedMirrors:0});
});

it('does not replay unconfirmed audio, report playback or strand the lease on cancellation', async () => {
  const f = floor(), audio = new SvcViewerAudio({ speechFloor: () => config });
  const frame = vi.fn();
  audio.subscribe(frame, vi.fn(), async () => false);
  complete(audio,'cancelled-clip');
  await audio.settled();
  expect(frame).not.toHaveBeenCalled();
  expect(f.owner).toBeUndefined();
  expect(audio.stats()).toMatchObject({completedMirrors:0,droppedMirrors:1});
});
