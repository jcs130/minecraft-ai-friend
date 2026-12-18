package org.afuhome.agentfriend;

import java.util.List;
import org.bukkit.entity.Villager;
import org.bukkit.inventory.MerchantRecipe;

/** Main-thread access for both fixed hosts and villagers. Never replace an existing offer. */
final class GuildHostTrades {
    private GuildHostTrades() { }

    static void ensure(Villager host) {
        recipes(host, () -> host.addTrades(2));
    }

    static List<MerchantRecipe> recipes(Villager host) {
        return recipes(host, null);
    }

    static List<MerchantRecipe> recipes(Villager host, Runnable fillEmpty) {
        // Even a read may lazily generate offers. Level 2+ cartographers can block the
        // server thread in findNearestMapStructure. Lower only the tier for the duration
        // of initialization. Changing profession, unlike tier, would discard trades.
        int level = host.getVillagerLevel();
        boolean novice = level > 1 && host.getProfession() == Villager.Profession.CARTOGRAPHER;
        try {
            if (novice) host.setVillagerLevel(1);
            List<MerchantRecipe> offers = host.getRecipes();
            if (!offers.isEmpty() || fillEmpty == null) return offers;
            fillEmpty.run();
            return host.getRecipes();
        } finally {
            if (novice) host.setVillagerLevel(level);
        }
    }
}
