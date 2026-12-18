/** Slot names match the live inventory equipment view. Missing is unknown, null is an observed empty slot. */
export const EQUIPMENT_SLOTS = ['head', 'chest', 'legs', 'feet', 'offhand'] as const;
export type EquipmentSample = Partial<Record<typeof EQUIPMENT_SLOTS[number], string | null>>;

/** Client-visible readback, independent of execution success and the Agent's goal. */
export interface ObservedEffect {
  schema: 'agent-mc-observed-effect/v1';
  skill: string;
  dimension: string;
  at: [number, number, number] | null;
  before: EffectSample;
  after: EffectSample;
  changed: { target: boolean | null; inventory: boolean | null; equipment?: boolean | null; position: boolean | null; window: boolean | null };
  status: 'changed' | 'unchanged' | 'unknown';
  coverage: 'client-visible-only';
  goalVerified: false;
}
export interface EffectSample {
  at: string;
  target: { name: string; stateId: number } | null;
  inventory: Record<string, number> | null;
  /** Optional on equip steps only. Only registry IDs, never display text or NBT. */
  equipment?: EquipmentSample;
  position: [number, number, number] | null;
  /** null is a known closed window; undefined means unavailable. */
  window?: { id: number; type: string } | null;
}
