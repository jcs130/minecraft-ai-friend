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
    LivingEntity focus(Player player);
    long generation(Player player,LivingEntity body);
    default String voiceFor(Player player,LivingEntity body,long generation) { return null; }
    void hear(Player player,LivingEntity body,String words);
    void withdraw(UUID listener);
}
