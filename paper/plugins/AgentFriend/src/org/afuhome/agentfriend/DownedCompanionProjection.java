package org.afuhome.agentfriend;

import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

/** Match the bridge's per-connection appearance. Never use names, owners or a previous combat target. */
final class DownedCompanionProjection {
    private DownedCompanionProjection() {}
    private static final String ORIGIN = "qd-companion-avatar-origin";

    static DownedCompanions.Projection tracked(Player viewer, UUID id) {
        if (!Bukkit.isPrimaryThread() || !viewer.isOnline() || Bukkit.getPlayer(viewer.getUniqueId()) != viewer) return null;
        try {
            Entity body = Bukkit.getEntity(id);
            if (!(body instanceof LivingEntity living) || !body.isValid() || body.isDead()
                    || living.isInvisible() || body.getWorld() != viewer.getWorld()) return null;
            if (visible(viewer, body)) return projection(body);
            // Citizens avatars mirror the maid. Check the bridge's own metadata and tracking;
            // a nearby player with the same display name cannot supply the binding.
            Plugin bridge = Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge");
            if (bridge == null || !bridge.isEnabled()) return null;
            Entity match = null;
            for (Entity avatar : body.getNearbyEntities(4, 4, 4)) {
                if (!(avatar instanceof Player) || !visible(viewer, avatar)) continue;
                if (avatar.getMetadata(ORIGIN).stream().noneMatch(v ->
                        v.getOwningPlugin() == bridge && id.equals(v.value()))) continue;
                if (match != null) return null;
                match = avatar;
            }
            return match == null ? null : projection(match);
        } catch (RuntimeException | LinkageError unavailable) {
            return null; // The identity stays authoritative even when an optional appearance is unavailable.
        }
    }

    private static boolean visible(Player viewer, Entity entity) {
        return entity.isValid() && !entity.isDead() && entity.getWorld() == viewer.getWorld()
            && !(entity instanceof LivingEntity living && living.isInvisible())
            && viewer.canSee(entity) && entity.getTrackedBy().contains(viewer);
    }

    private static DownedCompanions.Projection projection(Entity entity) {
        return new DownedCompanions.Projection(entity.getUniqueId(), entity.getEntityId());
    }
}
