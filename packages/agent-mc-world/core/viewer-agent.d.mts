/** Generated host bundle of mc-visual-console's Agent visualization bridge. */
export interface ViewerAgentBridge {
  publish(update: unknown): { ok: boolean; code: string };
  flush(force?: boolean): void;
  subscribeSocket(socket: unknown): () => void;
  dispose(): void;
}
export function createViewerAgentBridge(bot: unknown, options?: {
  getViewerSession?: () => unknown;
  getFlightState?: () => unknown;
}): ViewerAgentBridge;
export function publishAgentActivity(bot: unknown, value: unknown): boolean;
export function observeSentPackets(
  client: { write(name: string, params?: Record<string, unknown>): void },
  callback: (name: string, data: unknown) => void,
): () => void;
