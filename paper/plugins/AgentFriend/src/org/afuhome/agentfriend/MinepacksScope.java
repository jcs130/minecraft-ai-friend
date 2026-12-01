package org.afuhome.agentfriend;

import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;

/** Recognize only the installed Minepacks API holder and its exact owner. */
final class MinepacksScope {
    private MinepacksScope() {}

    static boolean owns(Player player, Inventory inventory, boolean edit) {
        var plugin = Bukkit.getPluginManager().getPlugin("Minepacks");
        if (plugin == null || !plugin.isEnabled() || inventory.getHolder() == null) return false;
        Object holder = inventory.getHolder();
        try {
            Class<?> api = Class.forName("at.pcgamingfreaks.Minepacks.Bukkit.API.Backpack",
                    false, plugin.getClass().getClassLoader());
            return api.isInstance(holder) && player.getUniqueId().equals(api.getMethod("getOwnerId").invoke(holder))
                    && (!edit || Boolean.TRUE.equals(api.getMethod("canEdit", Player.class).invoke(holder, player)));
        } catch (ReflectiveOperationException | LinkageError inaccessible) {
            return false;
        }
    }
}
