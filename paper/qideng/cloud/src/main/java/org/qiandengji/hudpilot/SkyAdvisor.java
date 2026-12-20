package org.qiandengji.hudpilot;

import java.util.List;

/** Optional Bukkit service for precomputed local rankings. Never block or do I/O on the server thread. */
@FunctionalInterface
public interface SkyAdvisor {
    record Context(String speaker, int coins, int bond, int shares, boolean trainingComplete,
                   boolean canClaim, boolean blessed, boolean night) {}
    /** Pick one of the supplied service IDs. Null or an unknown ID keeps the local decision. */
    String recommend(Context scene, List<String> services);
}
