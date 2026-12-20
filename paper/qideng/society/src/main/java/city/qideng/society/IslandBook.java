package city.qideng.society;

import java.util.UUID;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import static city.qideng.society.Cast.Person;

/** The desk works without a loaded Sky dimension. No cloud plugin classes on this surface. */
interface IslandBook {
    void start();
    String status();
    Person nearby(Player p,Person requested);
    LivingEntity onMap(Player p,Person requested);
    LivingEntity tracked(Player p,Person requested);
    String locate(Person x);
    void speak(Player p,Person x,String words);
    void narrate(Player p,Person x,String line);
    void letter(Player p,Person x);
    void withdraw(UUID visitor,boolean spokenOnly);
    void forget(Player p,Person x);
}
