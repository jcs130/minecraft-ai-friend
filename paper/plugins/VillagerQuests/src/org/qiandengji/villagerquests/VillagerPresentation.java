package org.qiandengji.villagerquests;

import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;

final class VillagerPresentation {
    private VillagerPresentation() {}

    static Entity visible(Player player, Villager body) {
        if (player.canSee(body)) return body;
        if (player.getWorld() != body.getWorld()) return null;
        var voice = Bukkit.getPluginManager().getPlugin("QiandengVoice");
        if (voice == null || !voice.isEnabled()) return null;
        try {
            var method = voice.getClass().getMethod("folkwaysAvatarForViewer", UUID.class, Player.class);
            Object match = method.invoke(voice, body.getUniqueId(), player);
            return match instanceof Entity entity && entity.getWorld() == body.getWorld() && player.canSee(entity)
                    ? entity : null;
        } catch (ReflectiveOperationException unavailable) {
            return null;
        }
    }
}
