import { createHash } from 'node:crypto';
import { aborted } from 'node:util';
import { GODVIEW_REVIEW_PNG_LIMIT, MinecraftAnalysisJobs, parseSceneReview, SCENE_REVIEW_MODES,
  SCENE_REVIEW_PNG_LIMIT } from '../../core/analysis-jobs.ts';
import { pngSize } from '../../core/client-skins.ts';
import type { ToolDef, ToolOutcome, WorldHost } from '../contracts/host.ts';
import type { BodyIdentity } from './body-contract.ts';
import { acceptsImages } from './visual.ts';

export type BodyVisionMode = typeof SCENE_REVIEW_MODES[number];
/** The producer stamps its own native body and level at capture, never at delivery. */
export interface BodyVisionFrame {
  bodyKind: BodyIdentity['kind']; bodyId: string; generation: string;
  serverId: string; worldKey: string; worldId?: string | null; instanceId?: string | null;
  mode: BodyVisionMode;
  /** Unix milliseconds at sampling. Only a fresh requested frame is accepted. */
  observedAt: number;
  png: Uint8Array;
}
export interface BodyVisionPort {
  /** Fixed, authorized viewpoints for this body. No caller-selected target, path, URL or camera controls. */
  readonly modes: readonly BodyVisionMode[];
  capture(mode: BodyVisionMode, signal: AbortSignal): Promise<BodyVisionFrame>;
}

const fail = (text: string): ToolOutcome => ({ text, failed: true });
const available = (host: WorldHost) => !!host.reviewMinecraftScene || acceptsImages(host);
const known = (value: string | null) => !!value?.trim() && value.trim() !== '*';
function stamp(id: BodyIdentity | null) {
  if (!id || !known(id.generation) || !known(id.world.worldKey) || !known(id.world.serverId)) return null;
  return { bodyKind: id.kind, bodyId: id.bodyId, generation: id.generation, serverId: id.world.serverId,
    worldKey: id.world.worldKey, worldId: id.world.uuid ?? null, instanceId: id.world.instanceId ?? null };
}

/** Reuse the normal scene-review job lane or return a PNG to an image-capable host. */
export function createBodyVision(port: BodyVisionPort, host: () => WorldHost | undefined,
  identity: () => BodyIdentity | null) {
  const modes = SCENE_REVIEW_MODES.filter(mode => port.modes.includes(mode));
  const scopeOf = (id: BodyIdentity | null) =>
    createHash('sha256').update(JSON.stringify([stamp(id), id?.world.dimension])).digest('hex');
  const jobs = new MinecraftAnalysisJobs(receipt => {
    const target = host();
    if (!target || scopeOf(identity()) !== receipt.scope) return;
    void target.pushEvent({ type: 'minecraft.analysis', senderKey: 'minecraft.analysis', source: 'minecraft',
      ts: receipt.endedAt!, origin: 'external', text: '[view ' + receipt.status + '] ' + receipt.jobId + '\n' + receipt.text,
      meta: { analysis: receipt } }, { trigger: 'debounce' }).catch(() => target.log.warn('Body view event delivery failed.'));
  });
  let direct: AbortController | undefined;
  let epoch = 0;
  function invalidate() {
    ++epoch;
    jobs.cancelAll();
    direct?.abort();
    direct = undefined;
  }
  const tool: ToolDef = {
    name: 'mc_review_view', tags: ['read'], bodyControl: 'independent', interruptible: true,
    description: 'Inspect this body’s own current view. Fixed cameras only. An accepted review returns later as minecraft.analysis.',
    parameters: { type: 'object', additionalProperties: false, properties: {
      mode: { type: 'string', enum: modes, default: modes[0] },
      purpose: { type: 'string', enum: ['general', 'build_critique'] },
      focus: { type: 'string', maxLength: 200 },
      force_image: { type: 'boolean' },
    } },
    async handler(args, ctx) {
      const target = host(), issued = epoch;
      const id = identity(), expected = stamp(id);
      if (!expected || !target || !available(target)) return fail('Current body view unavailable.');
      const request = parseSceneReview(args);
      const mode = request?.mode ?? modes[0];
      const purpose = request?.purpose ?? 'general';
      if (!request || request.godview || !mode || !modes.includes(mode)
          || (purpose !== 'general' && purpose !== 'build_critique')) return fail('Unsupported body camera or review request.');
      ctx.signal?.throwIfAborted();
      const scope = scopeOf(id);
      const current = () => issued === epoch && target === host() && scopeOf(identity()) === scope;
      const capture = async (signal: AbortSignal) => {
        signal.throwIfAborted();
        const started = Date.now();
        const frame = await port.capture(mode, signal);
        signal.throwIfAborted();
        if (!current() || !frame || frame.mode !== mode || !Number.isSafeInteger(frame.observedAt)
            || frame.observedAt < started || frame.observedAt > Date.now()
            || Object.entries(expected).some(([k,v]) => (frame[k as keyof BodyVisionFrame] ?? null) !== v))
          throw Error('Body view no longer current.');
        const limit = mode === 'godview' ? GODVIEW_REVIEW_PNG_LIMIT : SCENE_REVIEW_PNG_LIMIT;
        if (!(frame.png instanceof Uint8Array) || frame.png.byteLength > limit) throw Error('Invalid body frame.');
        const png = Buffer.from(frame.png);
        const size = pngSize(png);
        if (!size || !size.width || !size.height || size.width * size.height > 4096 * 4096
            || png.toString('ascii',12,16) !== 'IHDR' || png.toString('ascii',png.length-8,png.length-4) !== 'IEND')
          throw Error('Invalid body frame.');
        return { png, observedAt: frame.observedAt };
      };
      const review = target.reviewMinecraftScene;
      if (review) {
        const result = jobs.submit({ kind: 'view', scope,
          subject: JSON.stringify([mode, purpose, request.focus]), current, run: async signal => {
            try {
              const frame = await capture(signal);
              if (!current() || signal.aborted) throw Error('Stale view.');
              const text = await review({ kind: 'view', mode, purpose, focus: request.focus, png: frame.png }, signal);
              if (!text?.trim()) throw Error('Empty review.');
              return '[' + mode + ' ' + new Date(frame.observedAt).toISOString() + '] ' + text;
            } catch { throw Error('Body frame or review unavailable.'); }
          } });
        if ('error' in result) return fail(result.error);
        return { text: '后台分析 ' + result.receipt.jobId + (result.reused ? ' 已在进行' : ' 已受理') + '。结果将随事件送达。',
          data: { ...result.receipt }, meta: { analysis: result.receipt } };
      }
      if (direct) return fail('Body capture already in progress.');
      const controller = direct = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000), ...(ctx.signal ? [ctx.signal] : [])]);
      try {
        const pending = capture(signal);
        const frame = await Promise.race([pending, aborted(signal, pending)]);
        if (!frame || signal.aborted || !current() || !acceptsImages(target)) return fail('Body view unavailable.');
        const { png, observedAt } = frame;
        const text = '[mc_review_view] ' + new Date(observedAt).toISOString() + ' ' + mode;
        return { text, blobs: [{ bytes: png, mime: 'image/png', fallbackText: text }], data: { mode, observedAt } };
      } catch { return fail('Body frame unavailable.'); }
      finally { if (direct === controller) direct = undefined; }
    },
  };
  return { invalidate, tools(): ToolDef[] {
    const target = host();
    return modes.length && (!target || (available(target) && stamp(identity()))) ? [tool] : [];
  } };
}
