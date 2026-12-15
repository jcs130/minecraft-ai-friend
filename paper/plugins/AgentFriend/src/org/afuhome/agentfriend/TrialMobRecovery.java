package org.afuhome.agentfriend;

import java.util.UUID;

/** A complete floor can have several motionless ranged mobs. Give ordinary AI and a
 * walk to a clear firing position a chance before a last-resort relocation. */
final class TrialMobRecovery {
    enum Step { WAIT, WALK, RELOCATE }
    private static final long STALLED_MS = 12_000, SHOOTING_GRACE_MS = 24_000, WALK_MS = 6_000;
    private static final int[][] RING = {{5,0},{4,4},{0,5},{-4,4},{-5,0},{-4,-4},{0,-5},{4,-4},
            {5,2},{2,5},{-2,5},{-5,2},{-5,-2},{-2,-5},{2,-5},{5,-2}};

    private TrialMobRecovery() { }

    static Step step(long now, long moved, Long hit, Long hurt, Long shot, Long walked,
                     double distanceSquared, boolean clearSight) {
        long progress=Math.max(moved,Math.max(hit==null?0:hit,hurt==null?0:hurt));
        if (distanceSquared<=36 || now-progress<STALLED_MS) return Step.WAIT;
        // A shot is evidence of activity, not a hit. Blocked volleys cannot stall a run forever.
        if (clearSight && shot!=null && now-shot<8_000 && now-progress<SHOOTING_GRACE_MS)
            return Step.WAIT;
        if (walked==null || walked<progress) return Step.WALK;
        return now-walked<WALK_MS?Step.WAIT:Step.RELOCATE;
    }

    static int size(){return RING.length;}

    static int[] offset(UUID mob,int i) {
        int start=Math.floorMod(mob.hashCode(),RING.length);
        return RING[(start+i)%RING.length].clone();
    }
}
