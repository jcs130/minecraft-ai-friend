package org.qiandengji.hudpilot;

import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/** Optional output only. No microphone samples, world actions or account data enter the planner. */
@FunctionalInterface
public interface SkyNarrator {
    void say(Player listener, LivingEntity source, String role, String text);
}
