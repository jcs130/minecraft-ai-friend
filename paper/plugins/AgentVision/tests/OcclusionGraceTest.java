package org.afuhome.agentvision;

import java.util.concurrent.TimeUnit;

final class OcclusionGraceTest {
    private static int checks;

    private static void check(boolean value, String description) {
        checks++;
        if (!value) throw new AssertionError(description);
    }

    private static long millis(long value) {
        return TimeUnit.MILLISECONDS.toNanos(value);
    }

    public static void main(String[] args) {
        var enemy = new OcclusionGrace();
        check(!enemy.retain(millis(100)), "never-seen enemy");
        enemy.markVisible(false);
        check(!enemy.retain(millis(200)), "visible outside the retention scope");
        enemy.markVisible(true);
        check(enemy.seen() && !enemy.pending(), "direct sight qualifies without starting the timer");
        check(enemy.retain(millis(400)) && enemy.pending(), "first occluded sample starts the timer");
        check(enemy.retain(millis(699)), "still covered for less than 300 ms");
        check(!enemy.retain(millis(700)), "exact grace deadline");
        check(!enemy.seen() && !enemy.pending() && !enemy.retain(millis(701)), "no indefinite restarts");

        enemy.markVisible(true);
        check(enemy.retain(millis(900)), "a new direct sight establishes eligibility");
        enemy.markVisible(true);
        check(!enemy.pending(), "recovery immediately clears the timer");
        check(enemy.retain(millis(1200)), "a separate occlusion starts a new deadline");
        check(enemy.retain(millis(1499)) && !enemy.retain(millis(1500)), "separate occlusion gets exactly one deadline");

        enemy.markVisible(true);
        check(enemy.retain(millis(1600)), "qualified pair can enter grace");
        enemy.clear();
        check(!enemy.pending() && !enemy.retain(millis(1601)), "hard loss removes prior tracking evidence");
        var anotherEnemy = new OcclusionGrace();
        check(!anotherEnemy.retain(millis(1602)), "a replacement entity has no inherited evidence");

        enemy.markVisible(true);
        check(enemy.retain(Long.MAX_VALUE - millis(150))
                        && !enemy.retain(Long.MIN_VALUE + millis(150)),
                "monotonic timestamp wrapping does not extend the deadline");
        System.out.println("OcclusionGrace " + checks + "/" + checks);
    }
}
