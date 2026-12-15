package city.qideng.voice;

import java.util.UUID;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/** Main-thread binding. Only active registered residents can receive explicitly addressed voice. */
public interface FolkConversation {
    LivingEntity focus(Player player);
    long generation(Player player,LivingEntity body);
    void hear(Player player,LivingEntity body,String words);
    void withdraw(UUID listener);
}
