package local.tlmcompat.hybrid;

import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;

/** Read-only optional bridge. No capture, loading, teleport, recall, invitation or lease change. */
public final class TrialCompanionPreview {
    private TrialCompanionPreview() {}

    public static String inspect(Player owner) {
        if (!Bukkit.isPrimaryThread() || owner == null || !owner.isOnline() || owner.isDead()
                || !(Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge") instanceof HybridMaidPlugin plugin)
                || !plugin.isEnabled()) return "unverified";
        UUID player = owner.getUniqueId();
        UUID id = plugin.primaryPartner(player);
        var bodies = plugin.registeredBodies(player);
        if (id == null) return bodies.isEmpty() ? "no_registered_partner" : "not_authorized";
        if (!bodies.contains(id)) return "not_authorized";
        var body = HybridMaidPlugin.nativeMaid(Bukkit.getEntity(id));
        if (body == null || !body.isAlive() || body.isRemoved() || body.isNoAi()) return "body_unavailable";
        if (!player.equals(body.getOwnerUUID())) return "not_authorized";
        if (local.qdj.maids.brain.ResidentBodyAccess.managesCompanionMovement(id)
                || !plugin.nativeTravelAllowed(id)) return "managed_movement";
        if (!owner.getWorld().equals(body.getBukkitEntity().getWorld())) return "out_of_range";
        if (!plugin.trialPartner(owner, body)) return "not_authorized";
        return NativeMaidOwnerTravel.trialDeparture(plugin, owner, id);
    }
}
