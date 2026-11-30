import type { Bot } from 'mineflayer';
import type { EventEmitter } from 'node:events';

/** Observe confirmed window lifecycle immediately. A polling fallback alone
 * loses an entire fast craft/open/close cycle between two timer ticks. */
export function observeViewerContainer(
  bot: Pick<Bot, 'on' | 'off' | 'currentWindow'>,
  publish: (window: Bot['currentWindow']) => void,
): () => void {
  // prismarine-windows emits updateSlot; the Mineflayer declaration erases
  // its event map. Keep the emitter interface at this protocol boundary.
  let observed = bot.currentWindow;
  const slotEmitter = () => observed as unknown as EventEmitter | null;
  let disposed = false;
  let queued = false;
  let pending = false;
  const flushSlots = () => {
    if (!pending || disposed) return;
    pending = false;
    publish(observed);
  };
  // One server packet can update every slot. Publish its settled snapshot
  // once, while window open/close remain synchronous and cannot be coalesced.
  const onSlot = () => {
    if (disposed) return;
    pending = true;
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      flushSlots();
    });
  };
  const onLifecycle = () => {
    // Mineflayer sets currentWindow before emitting this event. Publish a
    // pending slot change against the previous window, before its close.
    flushSlots();
    slotEmitter()?.off('updateSlot', onSlot);
    observed = bot.currentWindow;
    slotEmitter()?.on('updateSlot', onSlot);
    publish(observed);
  };
  bot.on('windowOpen', onLifecycle);
  bot.on('windowClose', onLifecycle);
  slotEmitter()?.on('updateSlot', onSlot);
  return () => {
    if (disposed) return;
    disposed = true;
    bot.off('windowOpen', onLifecycle);
    bot.off('windowClose', onLifecycle);
    slotEmitter()?.off('updateSlot', onSlot);
    observed = null;
  };
}
