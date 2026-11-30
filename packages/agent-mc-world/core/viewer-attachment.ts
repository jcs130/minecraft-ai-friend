import type { Bot } from 'mineflayer';
import type { ModernViewerHandle, ModernViewerOptions } from './modern-viewer.ts';
import { loadViewerRelay, type RelayConfiguration } from './relay-port.ts';

export interface ConnectedViewerOptions extends Omit<ModernViewerOptions, 'relay'> {
  performanceBridge?: RelayConfiguration;
  signal?: AbortSignal;
}

/** Serve an authenticated playable connection without owning its transport or actions. */
export async function attachConnectedViewer(bot: Bot, options: ConnectedViewerOptions): Promise<ModernViewerHandle> {
  const { performanceBridge, signal, ...viewerOptions } = options;
  signal?.throwIfAborted();
  const { startModernViewer } = await import('./modern-viewer.ts');
  signal?.throwIfAborted();
  const relay = await loadViewerRelay(performanceBridge, viewerOptions.speechSourceId || bot.username);
  let viewer: ModernViewerHandle;
  try {
    signal?.throwIfAborted();
    viewer = await startModernViewer(bot, { ...viewerOptions, relay });
  } catch (error) {
    relay?.close();
    throw error;
  }
  if (signal?.aborted) {
    await viewer.close();
    signal.throwIfAborted();
  }
  return viewer;
}
