package local.tlmcompat.hybrid;

import java.util.UUID;

/** No dialogue-text heuristics. Only the bridge's own timed low-HP operation is checked. */
record TrialWarning(UUID owner, String scene, long created) {
    private static final long MAX_WAIT_NS = 4_000_000_000L;
    static boolean matches(String operation) {
        return operation != null && operation.matches("callout_owner_low_hp_[0-9]{1,12}");
    }
    String stale(UUID currentOwner, String currentScene, double health, double max, long now, boolean playing) {
        if (owner == null || !owner.equals(currentOwner)) return "warning_owner_changed";
        if (scene == null || scene.isBlank() || !scene.equals(currentScene)) return "warning_scene_changed";
        if (!Double.isFinite(health) || !Double.isFinite(max) || health <= 0 || max <= 0 || health / max > 0.35)
            return "warning_health_changed";
        if (!playing && (now - created < 0 || now - created >= MAX_WAIT_NS)) return "warning_expired";
        return "";
    }
}
