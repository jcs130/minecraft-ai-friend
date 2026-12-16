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

    /** Only the personal companion of this listener. No registration as a public resident. */
    default FolkConversation.Nearby nearby(Player owner) { return null; }

    /** Existing six-voice bridges retain their previous scope. Larger rosters require an exact binding. */
    default boolean voice(Player owner,LivingEntity body,long lease,String role) {
        return role!=null && role.matches("linxi|suli|vera|mia|barton|allen");
    }

    /** Main thread, after the owner has explicitly started a local private conversation. */
    default void hear(Player owner,LivingEntity body,long lease,String words) {}

    /** Single-use reentry for a deferred, local reply to this exact utterance. */
    default void hear(Player owner,LivingEntity body,long lease,String words,
                      java.util.function.Consumer<Runnable> resume){
        hear(owner,body,lease,words);
    }
}
