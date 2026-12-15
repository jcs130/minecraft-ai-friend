package org.qiandengji.hudpilot;

import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/** Optional output only. No microphone samples, world actions or account data enter the planner. */
@FunctionalInterface
public interface SkyNarrator {
    void say(Player listener, LivingEntity source, String role, String text);

    /** A private conversation has no menu instructions. Read every sentence when supported. */
    default void converse(Player listener, LivingEntity source, String role, String text) {
        say(listener,source,role,text);
    }
}
