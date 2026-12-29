import type { Bot } from 'mineflayer';
import type { SkillCall } from './skills.ts';
import type { StepOutcome } from './executor.ts';
import { craftItemDef } from './craft-product.ts';
import { taggedCraftChoice } from './tagged-crafting.ts';
import { CRAFTING_STATION, FURNACE_STATION, findStations } from './placement.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';

// A station is a reusable prerequisite, not an ingredient. The recipe handle
// decides whether an inventory grid is an alternative to a crafting table.
function requiresBench(bot: Bot, step: Extract<SkillCall, { skill: 'craft' }>): boolean {
  if (step.grid) return step.grid.length > 2 || step.grid.some(row => row.length > 2);
  const def = step.item && craftItemDef(bot, step.item);
  if (!def) return false;
  const tagged = taggedCraftChoice(bot, def.name, step.count);
  if (tagged) return tagged.recipe?.requiresTable === true;
  if (!bot.recipesAll) return false;
  const all = bot.recipesAll(def.id, null, true as never);
  return all.length > 0 && all.every(recipe => recipe.requiresTable === true);
}

function suppliedStation(step: SkillCall): string | undefined {
  if ('dryRun' in step && step.dryRun) return;
  if (step.skill === 'build' && 'material' in step) return step.material;
  if ((step.skill === 'craft' && !step.grid) || step.skill === 'take' || step.skill === 'pickup') {
    return step.item;
  }
}

/** Only an unsuccessful station supplier in this submission creates an
 * implicit edge. Declared dependencies and pinned furnaces stay authoritative.
 * If an alternative is available or inventory is unsettled let the normal skill
 * handle it. No persistent negative cache across a move or another task. */
export function missingStationStep(
  bot: Bot, steps: readonly SkillCall[], index: number, outcomes: readonly StepOutcome[],
): { step: number; label: string } | undefined {
  const step = steps[index];
  if (!index || !step || step.needs !== undefined || ('dryRun' in step && step.dryRun)) return;
  const station = step.skill === 'smelt' && !step.at ? FURNACE_STATION
    : step.skill === 'craft' ? CRAFTING_STATION : null;
  if (!station) return;
  for (let j = index - 1; j >= 0; --j) {
    const name = suppliedStation(steps[j]!);
    if (!name || !station.kinds.includes(name.replace(/^minecraft:/u, ''))) continue;
    if (outcomes[j] !== 'fail' && outcomes[j] !== 'skip') return;
    if (bot.currentWindow || bot.inventory.selectedItem || !inventoryReadConfirmed(bot)) return;
    if (bot.inventory.items().some(item => item.count > 0 && station.kinds.includes(item.name))) return;
    try {
      if (step.skill === 'craft' && !requiresBench(bot, step)) return;
      if (!bot.findBlocks || !station.kinds.some(id => bot.registry.blocksByName[id])) return;
      if (findStations(bot, 32, station.kinds).length) return;
    } catch {
      // A partial recipe registry or unloading chunks cannot prove the station is absent.
      return;
    }
    return { step: j + 1, label: station.label };
  }
}
