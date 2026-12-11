import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export interface SvcSpeechFloorConfig {
  /** Loopback HTTP origin of the shared playback coordinator. */
  url: string;
  /** Same floor participant name as this agent's other playback device. */
  agent: string;
}

export interface SvcSpeechFloorEvent {
  requestId: string;
  leaseId: string;
  state: 'waiting' | 'granted' | 'draining' | 'released' | 'failed';
  at: string;
  reason?: string;
}

function serviceOrigin(config: SvcSpeechFloorConfig) {
  const url = new URL(config.url);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || !/^[a-z][a-z0-9-]{0,39}$/.test(config.agent)) throw Error('SVC_SPEECH_FLOOR_CONFIG_INVALID');
  return url;
}

/** Release an orphaned stalled lease held by the same agent (e.g., after a process restart). */
export async function releaseStalledSvcSpeechFloor(
  config: SvcSpeechFloorConfig,
  minStalledMs = 15_000,
): Promise<boolean> {
  try {
    const base = serviceOrigin(config);
    const statusRes = await fetch(new URL('/v1/status', base), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(2_000),
    });
    if (!statusRes.ok) {
      await statusRes.body?.cancel().catch(() => {});
      return false;
    }
    const status = await statusRes.json() as {
      stalled?: unknown;
      active?: { agent?: unknown } | null;
    };
    if (status.stalled !== true || status.active?.agent !== config.agent) return false;
    const relRes = await fetch(new URL('/v1/release-stalled', base), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agent: config.agent, minStalledMs }),
      redirect: 'error',
      signal: AbortSignal.timeout(2_000),
    });
    if (!relRes.ok) {
      await relRes.body?.cancel().catch(() => {});
      return false;
    }
    const body = await relRes.json() as { released?: unknown };
    return body.released === true;
  } catch {
    return false;
  }
}

/** Hold the same exclusive playback lease that the local media device uses.
 * Synthesis and artifact reads happen before calling this function. The caller
 * drains already scheduled output after transmit settles, even on cancellation.
 */
export async function withSvcSpeechFloor<T>({ config, requestId, signal, check, transmit, drain, publish }: {
  config: SvcSpeechFloorConfig;
  requestId: string;
  signal: AbortSignal;
  check(): void;
  transmit(signal: AbortSignal): Promise<T>;
  drain(): Promise<void>;
  publish(event: SvcSpeechFloorEvent): void;
}): Promise<T> {
  const base = serviceOrigin(config);
  const leaseId = 'svc-' + randomUUID();
  const payload = JSON.stringify({ agent: config.agent, id: leaseId, secret: randomUUID() + randomUUID(), ownerPid: process.pid });
  const record = (state: SvcSpeechFloorEvent['state'], reason?: string) => {
    try { publish({ state, requestId, leaseId, at: new Date().toISOString(), ...(reason ? { reason } : {}) }); }
    catch { /* Diagnostics cannot interrupt an audible lease. */ }
  };
  const post = async (op: 'acquire' | 'release') => {
    const response = await fetch(new URL('/v1/' + op, base), { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: payload, redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Error('SVC_SPEECH_FLOOR_HTTP_' + response.status);
    }
    return await response.json() as { id?: unknown; state?: unknown; ok?: unknown };
  };
  const verifyGrant = async () => {
    const result = await post('acquire');
    if (result.id !== leaseId || (result.state !== 'granted' && result.state !== 'queued'))
      throw Error('SVC_SPEECH_FLOOR_RECEIPT_INVALID');
    return result.state === 'granted';
  };
  const ownership = new AbortController();
  const playback = AbortSignal.any([signal, ownership.signal]);
  const waitSignal = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const confirmCurrent = () => { waitSignal.throwIfAborted(); check(); };
  let contacted = false, safeToRelease = true;
  let heartbeat: Promise<void> | undefined;
  try {
    confirmCurrent();
    record('waiting');
    const waitStartedAt = Date.now();
    let lastStallCheckAt = 0;
    for (;;) {
      contacted = true;
      const granted = await verifyGrant();
      confirmCurrent();
      if (granted) break;
      const now = Date.now();
      if (now - waitStartedAt >= 1_500 && now - lastStallCheckAt >= 4_000) {
        lastStallCheckAt = now;
        const freed = await releaseStalledSvcSpeechFloor(config, 15_000);
        confirmCurrent();
        if (freed) continue;
      }
      await delay(250, undefined, { signal: waitSignal });
      confirmCurrent();
    }
    record('granted');
    // Do not allow a delayed heartbeat to re-queue after release.
    const beat = new AbortController();
    heartbeat = (async () => {
      try {
        while (!beat.signal.aborted) {
          await delay(2000, undefined, { signal: beat.signal });
          if (!beat.signal.aborted && !await verifyGrant()) throw Error('SVC_SPEECH_FLOOR_OWNERSHIP_LOST');
        }
      } catch {
        if (!beat.signal.aborted) ownership.abort(Error('SVC_SPEECH_FLOOR_OWNERSHIP_LOST'));
      }
    })();
    try {
      playback.throwIfAborted();
      safeToRelease = false;
      return await transmit(playback);
    } finally {
      try {
        if (!safeToRelease) {
          record('draining');
          await drain();
          safeToRelease = true;
        }
      } finally { beat.abort(); }
    }
  } finally {
    await heartbeat;
    if (contacted && safeToRelease) {
      // A lost acquire response can leave an active or queued request remotely.
      // Retrying release with the same lease identity is safe and idempotent.
      let released = false;
      for (let attempt = 0; attempt < 4 && !released; attempt++) {
        try { released = (await post('release')).ok === true; } catch { /* Keep the lease fenced until confirmed. */ }
        if (!released && attempt < 3) await delay(350);
      }
      if (released) record('released');
      else record('failed', 'release-unconfirmed');
    } else if (contacted) record('failed', 'audio-drain-unconfirmed');
  }
}
