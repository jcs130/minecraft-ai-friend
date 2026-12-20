package org.qiandengji.hudpilot;

import java.util.List;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.entity.Player;

/** Optional main-thread bridge. Only named gestures and plain words cross back into the island. */
public interface SkyDialogue {
    record Portrait(String id,String name,String job,String place,String nature,String story,
                    String wish,String friend,String mark,int tint) {}
    enum Gesture { SPEAK, WAVE, POINT }
    record Line(String words,Gesture gesture) {}

    /** The callback itself checks this visitor and body again. Only true means the line was delivered. */
    boolean ask(Player player,SkyCity.StageRole role,String words,boolean voice,
                boolean smallTalk,Predicate<Line> deliver);
    void cancel(UUID visitor);
    void observe(List<SkyCity.StageRole> loaded);
}
