import { EQUIPMENT_SLOTS, type EquipmentSample } from '../src/contracts/observed-effect.ts';

// Player inventory indices (never screen/container indices). Use the same
// vocabulary as mc_bag for the goal contract, observation and equip evidence.
const indices: Record<keyof EquipmentSample, number> = { head:5, chest:6, legs:7, feet:8, offhand:45 };
export const GEAR_SLOT_INDEX: ReadonlyArray<readonly [keyof EquipmentSample, number]> =
  EQUIPMENT_SLOTS.map(slot => [slot, indices[slot]] as const);
export function readGearIds(slots: readonly ({name?:string; count?:number} | null | undefined)[] | undefined): EquipmentSample {
  const sample:EquipmentSample={};
  for (const [key,index] of GEAR_SLOT_INDEX) {
    const value=slots?.[index];
    if (value===null) sample[key]=null;
    else if (typeof value?.name==='string' && value.name && (value.count===undefined||value.count>0))
      sample[key]=value.name.replace(/^minecraft:/,'');
  }
  return sample;
}
