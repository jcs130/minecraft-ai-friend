package city.qideng.society;

import java.util.UUID;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;

/** Local, main-thread extension. The society remains the owner of bodies, conversations and private marks. */
public interface GuildDoor {
    record Resident(String id,String name,String job,String district,String wish,String friend,String place) {}
    record Presence(String id,UUID body,long generation) {}
    record Memory(int branch,String title,String clue) {}
    boolean assigned(String id,Villager v);
    void open(Player viewer,String resident);
    boolean talk(Player viewer,String id,String words);
    /** Delivered private answer only. No transcript, side effects or audio replay. */
    default void answered(Player viewer,Presence actor) {}
    String nextResident(Player viewer);
    default java.util.List<String> newLetters(Player viewer) { return java.util.List.of(); }
    default void resume(Player viewer,String resident) { open(viewer,resident); }
    String civicHint(String resident);
}
