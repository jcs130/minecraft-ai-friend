import { describe, expect, it } from 'vitest';
import { IdleReadinessWakePolicy as ExtensionWakePolicy } from '../src/extension.ts';
import { IdleReadinessWakePolicy } from '../src/index.ts';

describe('IdleReadinessWakePolicy', () => {
  it('exposes the same controller through the SDK and the extension boundary', () => {
    expect(ExtensionWakePolicy).toBe(IdleReadinessWakePolicy);
  });

  it('issues at most two cues for continuous idle readiness', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number) => policy.sample({ nowMs, ready: true, busy: false });

    expect(tick(1_000)).toBeNull();
    expect(tick(90_999)).toBeNull();
    expect(tick(91_000)).toBe('initial');
    expect(tick(91_001)).toBeNull();
    expect(tick(270_999)).toBeNull();
    expect(tick(271_000)).toBe('retry');
    expect(tick(1_500_000)).toBeNull();
  });

  it('can change both thresholds while preserving reset and one retry per idle period', () => {
    const policy = new IdleReadinessWakePolicy({ initialIdleMs: 30_000, retryAfterCueMs: 45_000 });
    const tick = (nowMs: number, busy = false) => policy.sample({ nowMs, ready: true, busy });

    expect(tick(0)).toBeNull();
    expect(tick(29_999)).toBeNull();
    expect(tick(31_000)).toBe('initial');
    expect(tick(75_999)).toBeNull();
    expect(tick(76_000)).toBe('retry');
    expect(tick(900_000)).toBeNull();
    expect(tick(901_000, true)).toBeNull();
    expect(tick(902_000)).toBeNull();
    expect(tick(932_000)).toBe('initial');
  });

  it('rejects invalid threshold settings', () => {
    expect(() => new IdleReadinessWakePolicy({ initialIdleMs: 0 })).toThrow(/initialIdleMs/);
    expect(() => new IdleReadinessWakePolicy({ retryAfterCueMs: 1.5 })).toThrow(/retryAfterCueMs/);
    expect(() => new IdleReadinessWakePolicy({ retryAfterCueMs: Infinity })).toThrow(/retryAfterCueMs/);
    expect(() => new IdleReadinessWakePolicy({ recheckAfterRetryMs: 1 })).toThrow(/recheckAfterRetryMs/);
  });

  it('rechecks a blocked body at a slower rate and stays quiet once the host clears the blocker', () => {
    const policy = new IdleReadinessWakePolicy({
      initialIdleMs: 35_000, retryAfterCueMs: 90_000, recheckAfterRetryMs: 300_000,
    });
    const tick = (nowMs: number, recheck = true, busy = false) => policy.sample({ nowMs, ready: true, busy, recheck });
    expect(tick(0)).toBeNull();
    expect(tick(35_000)).toBe('initial');
    expect(tick(125_000)).toBe('retry');
    expect(tick(424_999)).toBeNull();
    expect(tick(425_000)).toBe('recheck');
    expect(tick(425_001)).toBeNull();
    expect(tick(725_000, false)).toBeNull();
    expect(tick(730_000)).toBe('recheck');
    expect(tick(740_000, true, true)).toBeNull();
    expect(tick(741_000)).toBeNull();
    expect(tick(776_000)).toBe('initial');
  });

  it('counts the retry delay from actual emission after a skipped sample', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number) => policy.sample({ nowMs, ready: true, busy: false });

    expect(tick(0)).toBeNull();
    expect(tick(120_000)).toBe('initial');
    expect(tick(299_999)).toBeNull();
    expect(tick(300_000)).toBe('retry');
  });

  it('starts a fresh quiet period after native work', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number, busy = false) => policy.sample({ nowMs, ready: true, busy });

    expect(tick(0)).toBeNull();
    expect(tick(90_000)).toBe('initial');
    expect(tick(200_000, true)).toBeNull();
    expect(tick(201_000)).toBeNull();
    expect(tick(290_999)).toBeNull();
    expect(tick(291_000)).toBe('initial');
  });

  it('clears evidence after readiness is lost or the connection is replaced', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number, ready = true) => policy.sample({ nowMs, ready, busy: false });

    expect(tick(0)).toBeNull();
    expect(tick(90_000)).toBe('initial');
    expect(tick(600_000, false)).toBeNull();
    expect(tick(601_000)).toBeNull();
    expect(tick(650_000)).toBeNull();
    policy.reset();
    expect(tick(680_000)).toBeNull();
    expect(tick(769_999)).toBeNull();
    expect(tick(770_000)).toBe('initial');
  });

  it('ignores invalid time and does not issue a cue after a backwards clock jump', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number) => policy.sample({ nowMs, ready: true, busy: false });

    expect(tick(Number.POSITIVE_INFINITY)).toBeNull();
    expect(tick(100_000)).toBeNull();
    expect(tick(10_000)).toBeNull();
    expect(tick(190_000)).toBe('initial');
    expect(tick(100_000)).toBeNull();
    expect(tick(370_000)).toBe('retry');
  });
});
