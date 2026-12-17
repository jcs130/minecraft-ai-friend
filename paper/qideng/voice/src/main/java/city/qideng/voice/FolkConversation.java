package city.qideng.voice;

import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/** Main-thread binding. Only active registered residents can receive explicitly addressed voice. */
public interface FolkConversation {
    record Nearby(String name,LivingEntity body,long generation) {}
    default Collection<Nearby> nearbySpeakers(Player player) { return List.of(); }
    default Collection<String> speakerNames() { return List.of(); }
    /** A real microphone utterance just started. Never called for a silent passer-by. */
    default void attending(Player player,LivingEntity body,long generation) {}
    /** A spoken local request for directions may show the speaker a personal route. */
    default boolean askDirections(Player player,String words){return false;}
    LivingEntity focus(Player player);
    long generation(Player player,LivingEntity body);
    default String voiceFor(Player player,LivingEntity body,long generation) { return null; }
    /** Playback never grants microphone routing, in particular inside one's own trade window. */
    default long playbackGeneration(Player p,LivingEntity speaker,String role) {
        long gen=generation(p,speaker);
        return gen>0 && role!=null && role.equals(voiceFor(p,speaker,gen))?gen:-1;
    }
    void hear(Player player,LivingEntity body,String words);
    void withdraw(UUID listener);
}
