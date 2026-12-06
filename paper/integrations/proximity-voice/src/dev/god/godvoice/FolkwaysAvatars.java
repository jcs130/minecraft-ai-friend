package dev.god.godvoice;

import java.util.List;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.metadata.MetadataValue;
import org.bukkit.plugin.Plugin;

/** A trusted avatar can stand in for visibility. Identity and distance stay on the native resident. */
final class FolkwaysAvatars {
    private static final String PLUGIN = "FolkwaysCitizens";
    private static final String AVATAR = "qd-folkways-citizens-avatar";
    private static final String ORIGIN = "qd-folkways-citizens-origin";

    private FolkwaysAvatars() {}

    static Entity origin(Entity avatar) {
        Plugin owner = plugin();
        if (avatar == null || owner == null) return null;
        UUID originId = ownedUuid(avatar.getMetadata(ORIGIN), owner);
        if (originId == null) return null;
        Entity origin = Bukkit.getEntity(originId);
        return matches(owner, origin, avatar) ? origin : null;
    }

    static Entity visibleFor(Player viewer, Entity origin) {
        if (origin == null || viewer == null || !viewer.getWorld().equals(origin.getWorld())) return null;
        Plugin owner = plugin();
        if (owner != null) {
            UUID avatarId = ownedUuid(origin.getMetadata(AVATAR), owner);
            Entity avatar = avatarId == null ? null : Bukkit.getEntity(avatarId);
            if (matches(owner, origin, avatar) && viewer.canSee(avatar)) return avatar;
        }
        return viewer.canSee(origin) ? origin : null;
    }

    private static Plugin plugin() {
        if (!Bukkit.isPrimaryThread()) return null;
        Plugin candidate = Bukkit.getPluginManager().getPlugin(PLUGIN);
        return candidate != null && candidate.isEnabled() ? candidate : null;
    }

    private static boolean matches(Plugin owner, Entity origin, Entity avatar) {
        if (origin == null || !(avatar instanceof Player) || !avatar.isValid() || avatar.isDead()
                || avatar.isInvisible() || !avatar.hasMetadata("NPC")
                || !origin.isValid() || origin.isDead() || origin.isInvisible()
                || !origin.getWorld().equals(avatar.getWorld())) return false;
        return reciprocal(origin.getUniqueId(), avatar.getUniqueId(),
                ownedUuid(origin.getMetadata(AVATAR), owner), ownedUuid(avatar.getMetadata(ORIGIN), owner),
                origin.getLocation().distanceSquared(avatar.getLocation()))
                && (FolkwaysTurns.isFolkwaysBody(origin) || origin instanceof Villager);
    }

    static UUID ownedUuid(List<MetadataValue> metadata, Plugin owner) {
        UUID result = null;
        for (MetadataValue entry : metadata) {
            if (entry.getOwningPlugin() != owner) continue;
            if (result != null || !(entry.value() instanceof UUID value)) return null;
            result = value;
        }
        return result;
    }

    static boolean reciprocal(UUID origin, UUID avatar, UUID taggedAvatar, UUID taggedOrigin, double distanceSquared) {
        return !origin.equals(avatar) && origin.equals(taggedOrigin) && avatar.equals(taggedAvatar)
                && distanceSquared >= 0 && distanceSquared <= 4.0;
    }
}
