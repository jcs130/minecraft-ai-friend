package org.afuhome.agentfriend;

import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/** Vacated members share the original pause deadline even after the first return. */
record DungeonReturnWindow(long deadline, Set<UUID> members) {
    DungeonReturnWindow {
        members=Set.copyOf(members);
    }

    static long deadline(long pausedAt,long started,long faultPaused,long grace,long limit){
        return pausedAt<=0?0:Math.min(pausedAt+grace,started+faultPaused+limit);
    }

    boolean allows(UUID id,long now){
        return now<deadline&&members.contains(id);
    }

    DungeonReturnWindow without(UUID id){
        var remaining=new HashSet<>(members);
        remaining.remove(id);
        return new DungeonReturnWindow(deadline,remaining);
    }
}
