package com.dwinovo.numen.task.combat;

/** Deterministic replay of native refusal edges, not a second implementation. */
public final class DefenseReplanTest {
    private static final Object FOE = new Object();

    private static void check(boolean value) {
        if (!value) throw new AssertionError("Unexpected defense replan decision");
    }

    private static DefenseReplan stalled() {
        var pacer = new DefenseReplan();
        check(!pacer.defer(0, FOE, 7, 3.8, null, false));
        check(!pacer.defer(1, FOE, 7, 3.9, new Object(), false));
        check(!pacer.defer(2, FOE, 7, 3.8, new Object(), false));
        check(pacer.defer(3, FOE, 7, 3.7, new Object(), false));
        return pacer;
    }

    // The runner inserts the patched combat task's actual decision method here.
    private static final class Scene {
        final DefenseReplan defense = new DefenseReplan();
        final Scene player = this, target = this, nav = this;
        java.util.List<Scene> hostiles = java.util.List.of(target);
        boolean bowFighting, explosive, outmatched, route, falling;
        int hurtTime;
        long tick;
        Object nearestRefusal() { return new Object(); }
        java.util.List<?> remaining() { return route ? java.util.List.of(1) : java.util.List.of(); }
        boolean isRemoved() { return false; }
        boolean onGround() { return !falling; }
        Scene level() { return this; }
        long getGameTime() { return tick++; }
        long asLong() { return 7; }
        double distanceTo(Scene target) { return 3.8; }
        static class Feet { static Scene cell(Scene actor) { return actor; } }
        static class Menace {
            static boolean explodes(Scene actor) { return actor.explosive; }
            static boolean outmatched(Scene actor) { return actor.outmatched; }
        }
        // INSERT_NATIVE_DECISION
    }

    private static void release(java.util.function.Consumer<Scene> change) {
        Scene scene = new Scene();
        for (int i = 0; i < 3; i++) check(!scene.deferDefenseSearch());
        check(scene.deferDefenseSearch());
        change.accept(scene);
        check(!scene.deferDefenseSearch());
    }

    public static void main(String[] args) {
        release(s -> s.hurtTime = 10);
        release(s -> s.route = true);
        release(s -> s.bowFighting = true);
        release(s -> s.hostiles = java.util.List.of(s.target, new Scene()));
        release(s -> s.explosive = true);
        release(s -> s.outmatched = true);
        release(s -> s.falling = true);
        var pacer = new DefenseReplan();
        Object same = new Object();
        for (int tick = 0; tick < 120; tick++) {
            check(!pacer.defer(tick, FOE, 7, 3.8, tick == 0 ? null : same, false));
        }
        pacer = stalled();
        long start = 3;
        for (int interval : new int[]{10, 20, 40, 40}) {
            for (long t = start + 1; t < start + interval; t++)
                check(pacer.defer(t, FOE, 7, 3.8, null, false));
            start += interval;
            check(!pacer.defer(start, FOE, 7, 3.8, null, false));
            check(!pacer.defer(start + 1, FOE, 7, 3.8, new Object(), false));
            check(!pacer.defer(start + 2, FOE, 7, 3.8, new Object(), false));
            check(pacer.defer(start + 3, FOE, 7, 3.8, new Object(), false));
            start += 3;
        }
        check(!stalled().defer(4, FOE, 7, 3.8, null, true)); // hit or path found
        check(!stalled().defer(4, FOE, 7, 3.55, null, false));
        check(!stalled().defer(4, new Object(), 7, 3.8, null, false));
        check(!stalled().defer(4, FOE, 8, 3.8, null, false));
        check(!stalled().defer(4, null, 7, 3.8, null, false));
        pacer = stalled();
        pacer.reset(); // melee became possible, switched target mode, or multiple threats
        check(!pacer.defer(4, FOE, 7, 3.8, null, false));

        // Two minutes at 20 TPS, moving foe, one fresh blockage every other tick
        // while navigating. A stale blockage is never counted twice.
        pacer = new DefenseReplan();
        int sent = 0;
        Object refusal = null;
        for (int tick = 0; tick < 2400; tick++) {
            boolean pause = pacer.defer(tick, FOE, 7, 3.8 + (tick % 9) * .02, refusal, false);
            if (pause) refusal = null;
            else if ((tick & 1) == 0) {
                refusal = new Object();
                sent++;
            }
        }
        check(sent > 0 && sent < 240);
        System.out.println("PASS repeated refusals, 10/20/40 tick cap and immediate release. Synthetic searches 1200 -> " + sent);
    }
}
