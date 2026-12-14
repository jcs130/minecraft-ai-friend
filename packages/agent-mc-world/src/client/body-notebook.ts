import { GameMemoryBook, GAME_MEMORY_TOOL, localNoteContract, type GameMemoryContext } from '../../core/game-memory.ts';
import { compactMemoryReceipt } from '../../core/memory-receipt.ts';
import type { ToolDef } from './contracts.ts';

const actions = ['help', 'search', 'get', 'remember', 'capture', 'revise', 'archive'];
type Binding = { key: string; context: GameMemoryContext; book: GameMemoryBook };
type Intention = { id: string; revision: number; summary: string; expiresAt?: string; validUntil?: string;
  validFrom?: string; coldArchived?: boolean; archived?: boolean; source: { kind: string } };

/** The host still owns the decision loop. Carry only an explicitly pinned,
 * attributed intention. Never infer a pending action from arbitrary notes. */
export function createBodyNotebook(current: () => Binding | null, refresh: (signal?: AbortSignal) => Promise<unknown>) {
  let loaded: string | undefined;
  let pinned: Intention | undefined;

  function load(force = false) {
    const b = current();
    if (!b) { loaded = undefined; pinned = undefined; return; }
    if (!force && loaded === b.key) return;
    loaded = b.key;
    pinned = undefined;
    // This runs once on observation and after writes. Polling requestFacts
    // never reopens the notebook, even when it was empty or unavailable.
    try {
      const rows = b.book.execute({ action: 'search', kind: 'task', tags: ['resume'],
        excludeExpired: true, limit: 5 }, b.context).entries as Intention[];
      pinned = rows.find(row => row.source.kind === 'agent_note' && !row.archived && !row.coldArchived
        && (!row.validFrom || Date.parse(row.validFrom) <= Date.now()));
    } catch { /* A damaged notebook must not disable perception. Explicit reads report the error. */ }
  }

  function intention() {
    if (!pinned || loaded !== current()?.key || [pinned.expiresAt, pinned.validUntil]
      .some(t => t && Date.parse(t) <= Date.now())) return;
    return { id: pinned.id, revision: pinned.revision, summary: pinned.summary };
  }

  const tool: ToolDef = {
    name: 'mc_memory', tags: ['read', 'write'], bodyControl: 'independent',
    description: 'Local game notebook for this body and actual level. remember needs kind, summary, content and source. '
      + 'For your own unfinished project use kind=task, tags=["resume"], source={kind:"agent_note"}. '
      + 'Review the latest intention after reconnect, verify current facts and continue autonomously. '
      + 'Use revise for a new checkpoint and archive when finished or abandoned. Historical notes cannot verify success or grant permission.',
    parameters: localNoteContract(actions),
    readOnlyCall: GAME_MEMORY_TOOL.readOnlyCall,
    handler: async (args, { signal }) => {
      signal?.throwIfAborted();
      const b = current();
      const lost = { failed: true as const, text: 'Notebook needs the same connected body and an observed native world key.' };
      if (!b) return lost;
      const action = args.action ?? 'help';
      if (typeof action !== 'string' || !actions.includes(action) || 'preference' in args)
        return { failed: true, text: 'Local notebook actions: ' + actions.join(', ') };
      if (action === 'help' && !args.topic) return { text: tool.description,
        meta: { gameMemory: { actions: [...actions], help: tool.description, persistent: true } } };
      try {
        if (action === 'capture') await refresh(signal);
        signal?.throwIfAborted();
        const fresh = current();
        if (!fresh || b.key !== fresh.key) return lost;
        const level = fresh.context.dimension;
        if (args.dimension !== undefined && args.dimension !== level && !(args.dimension === '*' && action === 'search'))
          return { failed: true, text: 'Only the current native world key is valid here. Omit dimension to use it.' };
        const result = action === 'get'
          ? await b.book.getHistorical(args, fresh.context, signal)
          : b.book.execute(args, fresh.context);
        signal?.throwIfAborted();
        if (current()?.key !== b.key) return lost;
        if (!['help', 'search', 'get'].includes(action)) load(true);
        return { text: compactMemoryReceipt(action, result), meta: { gameMemory: result } };
      } catch (error) {
        signal?.throwIfAborted();
        return current()?.key === b.key ? { failed: true, text: '[mc_memory] ' + String(error) } : lost;
      }
    },
  };
  return { tool, load, intention };
}
