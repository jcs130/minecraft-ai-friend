package city.qideng.voice;

import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/** Register a local-only implementation with Bukkit ServicesManager. All callbacks run on the main thread. */
public interface SkySpeech {
    /** Start a local worker off-thread, without any player identifier, text, PCM or capture permission. */
    default void prepareOutput() {}
    default void prepareInput() {}

    /** Return the visible island NPC in range and in the player's line of sight, or null. */
    LivingEntity nearest(Player listener);
    default Collection<FolkConversation.Nearby> nearbySpeakers(Player listener) { return List.of(); }
    default Collection<String> speakerNames() { return List.of(); }

    /**
     * Takes ownership of at most six seconds of signed 48 kHz mono PCM.
     * Transcribe locally off the main thread, then wipe the array. No storage or forwarding.
     */
    void listen(Player listener, UUID utterance, short[] pcm48k);

    /** Invalidate pending transcription, text and speech from this listener's previous turn. */
    default void cancel(UUID listener) {}
}
