/** Discovery data, not an executable plan, current permission or model policy. */
export const MINECRAFT_OPTION_INTENTS = ['food', 'equipment', 'travel', 'water', 'inventory', 'explore', 'method', 'inspire'] as const;
export type MinecraftOptionIntent = typeof MINECRAFT_OPTION_INTENTS[number];
export interface MinecraftOption {
  id: string;
  intents: readonly MinecraftOptionIntent[];
  title: string;
  purpose: string;
  /** Support describes the implementation. It does not establish current eligibility. */
  support: 'supported' | 'unsupported' | 'unknown';
  evidence: readonly string[];
  checks: readonly string[];
  read: readonly { tool: string; args: Readonly<Record<string, unknown>> }[];
  source: { kind: 'core' | 'server-observation'; reference: string; observedAt?: string };
}
export interface MinecraftOptionContext {
  sampledAt: string;
  backend: 'mineflayer' | 'java-client';
  food: number | null;
  oxygen: number | null;
  /** Water at the head or observed feet contact; a breathing surface swimmer remains in water. */
  inWater: boolean | null;
  /** Kept separate from body contact; surfaced oxygen is not treated as a confirmed refill. */
  headInWater?: boolean | null;
  /** null means unavailable/unclassified; zero means observed none in carried inventory only. */
  carriedFood: number | null;
  carriedBoats: number | null;
  /** Current attachment, not an inventory item. Undefined is unobserved; null means no reported mount. */
  currentVehicle?: { entityId: number | null; name: string | null } | null;
  /** Bounded visible boat observations from this sample, never a claim of ownership or an empty seat. */
  nearbyBoats?: readonly { entityId?: number; name: string; distance: number }[];
  /** Last unrecovered boat dismounted by this body in the current world/dimension (within 160m). */
  parkedBoat?: { entityId: number; name: string; at: [number, number, number]; distance: number; loaded: boolean } | null;
  /** Bounded visible mount/minecart observations from this sample. */
  nearbyMounts?: readonly { entityId?: number; name: string; distance: number }[];
  /** Carried mount equipment/gear observed in current inventory only; null when inventory is unsynced. */
  mountSupplies?: readonly { name: string; count: number }[] | null;
  /** Bounded visible animal observations from this sample. */
  nearbyAnimals?: readonly { entityId?: number; name: string; distance: number }[];
  /** Carried animal gear/feed, with dedicated gear before ordinary food; null when inventory is unsynced. */
  animalSupplies?: readonly { name: string; count: number }[] | null;
  /** Observed inventory only, not a recipe or a claim of craftability. Omitted by older producers. */
  boatSupplies?: { stacks: readonly { name: string; count: number }[]; omitted: number; craftingTables: number } | null;
  /** Observed local water crossing scale along heading/route; 'ditch' skips boat prompts. */
  waterCrossing?: 'none' | 'ditch' | 'long_water';
  /** Most recent confirmed dry shore (or nearby observed bank) for safe water fallback. */
  confirmedShore?: { at: [number, number, number]; distanceBlocks: number; direction: string; raisedAboveY?: number } | null;
  /** Carried vanilla maps observed in synced inventory/offhand only; null when inventory is unsynced. */
  carriedMaps?: { filled: number; empty: number } | null;
  /** Observed map-crafting/extension materials in current inventory only; null when unsynced. */
  mapSupplies?: readonly { name: string; count: number }[] | null;
  /** Observed recent pacing/circling telemetry in the current world/dimension when detected. */
  pacingLoop?: { minutes: number; pathBlocks: number; spanBlocks: number; netBlocks: number } | null;
  /** Recognized native melee gear and ordinary arrows in the current carried sample only. */
  meleeEquipment?: readonly string[] | null;
  arrows?: number | null;
  freeSlots: number | null;
  travelling: boolean;
  bodyTask: string | null;
  bodyRestriction: string | null;
}
export interface MinecraftOptionsSnapshot {
  schema: 'minecraft-options/v1';
  context: MinecraftOptionContext;
  options: readonly MinecraftOption[];
}
