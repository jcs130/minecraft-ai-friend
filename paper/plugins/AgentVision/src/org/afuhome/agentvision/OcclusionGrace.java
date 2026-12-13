package org.afuhome.agentvision;

import java.util.concurrent.TimeUnit;

/** Per-viewer history for one concrete enemy instance. */
final class OcclusionGrace {
    private static final long DURATION_NANOS = TimeUnit.MILLISECONDS.toNanos(300);
    private boolean seen;
    private boolean pending;
    private long firstBlockedAt;

    boolean seen() { return seen; }
    boolean pending() { return pending; }

    void markVisible(boolean eligible) {
        seen = eligible;
        pending = false;
    }

    boolean retain(long now) {
        if (!seen) return false;
        if (!pending) {
            pending = true;
            firstBlockedAt = now;
        }
        if (now - firstBlockedAt < DURATION_NANOS) return true;
        clear();
        return false;
    }

    void clear() {
        markVisible(false);
    }
}
