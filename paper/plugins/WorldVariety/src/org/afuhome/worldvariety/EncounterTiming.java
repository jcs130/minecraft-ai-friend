package org.afuhome.worldvariety;

/** Main thread only. Each search owns one ticket through preflight and start. */
final class EncounterTiming {
    private static final long MINUTE = 60_000L;
    private long next, serial, pending;
    private int failures;

    EncounterTiming(long now, long savedNext, int savedFailures) {
        next = Math.max(now + MINUTE, savedNext);
        failures = Math.clamp(savedFailures, 0, 4);
    }

    boolean ready(long now) { return pending == 0 && now >= next; }
    long next() { return next; }
    int failures() { return failures; }
    boolean owns(long ticket) { return ticket != 0 && pending == ticket; }

    long begin(long now, long interval) {
        if (!ready(now)) return 0;
        // Crash recovery assumes a start might have happened. An unresolved
        // future never frees the live ticket simply because time elapsed.
        next = now + interval;
        pending = ++serial;
        return pending;
    }

    boolean finish(long ticket, long now, long interval, boolean success) {
        if (!owns(ticket)) return false;
        pending = 0;
        failures = success ? 0 : Math.min(4, failures + 1);
        // Three rapid retries at most. Continued failures probe at a lower rate.
        next = now + switch (failures) {
            case 0 -> interval;
            case 1 -> MINUTE;
            case 2 -> 2 * MINUTE;
            case 3 -> 4 * MINUTE;
            default -> 15 * MINUTE;
        };
        return true;
    }
}
