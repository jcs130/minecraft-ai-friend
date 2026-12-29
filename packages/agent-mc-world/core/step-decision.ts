/** Decision support, not a new task state machine or an automatic retry policy. */
export interface StepDecision {
  status: 'completed' | 'partial' | 'blocked' | 'noop' | 'skipped' | 'cancelled' | 'unknown';
  reason: string | null;
  completed: number | null;
  /** Canonical target of a measured item recipe, never inferred from a bag delta. */
  producedItem?: string;
  /** Only confirmed, newly received items from output slot 2. */
  furnaceOutput?: { item: string; count: number };
  /** Inventory observations across a suspended recipe. The source of any delta is unknown. */
  interruptedStock?: { item: string; before: number; held: number; delta: number };
  remaining: number | null;
  unit: 'steps' | 'items' | 'cells' | null;
  retryable: boolean;
  retry_after: number | null;
  continue_when: string | null;
  next_safe_read: { tool: string; arguments: Record<string,unknown> } | null;
}
export function stepDecision(outcome: 'ok'|'noop'|'partial'|'fail'|'skip'|'cut', code?: string,
  progress?: { done: number; total: number }, details?: Partial<StepDecision>): StepDecision {
  const uncertain = ['container-window-changed','container-window-rollback','container-transfer-unconfirmed','inventory-click-sync','use-hand-changed',
    'execution-context-changed','fishing-loot-unconfirmed','fishing-reel-unconfirmed','food-consumption-unconfirmed','attack-target-unconfirmed'].includes(code ?? '');
  const conditions: Record<string,string> = {
    'control-no-progress': 'Read the original control receipt and fresh local geometry/pose before choosing another movement. Input duration is not displacement; the cause remains unknown. Do not replay the same input as a confirmed route.',
    'target-not-ready': 'Observe the specified target again after its readiness changes; do not repeat unchanged input.',
    'container-selector-unmatched': 'Use the current container contents or a different observed source. This lookup says nothing about other locations.',
    'no-loaded-container': 'Check the active world and known storage location before approaching a container in loaded terrain.',
    'inventory-click-sync': 'Wait for a synchronized inventory. Check the current cursor, bag and container before deciding what remains. Do not replay an unconfirmed transfer.',
    'inventory-read-unconfirmed': 'Wait for complete synchronized slots before using the inventory read.',
    'container-full': 'Free compatible destination slots or explicitly select a different container.',
    'pathfinder-no-path': 'Inspect geometry and select a reachable route; permissions and collision remain unchanged.',
    'pathfinder-planning-stalled': 'No native movement was issued during this interval. Inspect current height, support and route entrances or choose an observed waypoint. This does not prove physical immobilization, a frozen server, or that all routes are unreachable.',
    'navigation-location-changed': 'The server relocated the player or changed worlds. The old physical route was released. Read the current world and landing before choosing a new route for the original goal; do not replay old coordinates as a retry or infer a collision failure.',
    'protection-denied': 'If server-protected, use another target and do not bypass; if locally preserved as an unverified built block or workstation you intentionally want to remove, use excavate with built:"remove" (or storage:"remove" for a single container) on that cell.',
    'food-not-consumable': 'This server item is not a food supply. Use a different, edible stack.',
    'food-consumption-unconfirmed': 'Read current inventory, hand and nutrition after synchronization; do not replay an unconfirmed consumption.',
    'attack-target-unconfirmed': 'Read the original attack receipt and fresh entity observations. Lost tracking does not establish death or kill credit; do not replay an unknown attack.',
  };
  return { status: uncertain ? 'unknown' : outcome === 'ok' ? 'completed' : outcome === 'fail' ? 'blocked'
    : outcome === 'skip' ? 'skipped' : outcome === 'cut' ? 'cancelled' : outcome,
    reason: code ?? null, completed: progress?.done ?? (outcome === 'ok' ? 1 : null),
    remaining: progress ? Math.max(0,progress.total-progress.done) : outcome === 'ok' ? 0 : null,
    unit: progress ? null : outcome === 'ok' ? 'steps' : null,
    retryable: false, retry_after: null, continue_when: code?.startsWith('protection.rule.')
      ? 'The server refused this placement. Choose a permitted site or verify changed permissions before trying again.'
      : code ? conditions[code] ?? null : null,
    next_safe_read: { tool: code === 'food-not-consumable' || code === 'food-consumption-unconfirmed' || code === 'inventory-click-sync' ? 'mc_bag' : 'mc_queue', arguments: {} }, ...details };
}
