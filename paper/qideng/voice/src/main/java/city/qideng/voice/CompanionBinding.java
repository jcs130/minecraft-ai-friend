package city.qideng.voice;

import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/**
 * Optional Bukkit service owned by QidengAgents. Called only on the server thread.
 * Return the current positive lease generation for this owner and this exact loaded companion.
 * Return -1 for a different owner, a paused/expired lease, a stale body or no binding.
 * Must not load chunks, block, move an entity or initiate another reply.
 */
@FunctionalInterface
public interface CompanionBinding {
    long generation(Player owner, LivingEntity body);
}
