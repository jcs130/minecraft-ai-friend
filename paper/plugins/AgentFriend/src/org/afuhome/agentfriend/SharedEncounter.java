package org.afuhome.agentfriend;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Only the entrance countdown is ephemeral. The original Run, outcome and edit
 * journal remain authoritative for combat, return tickets, rewards and recovery. */
final class SharedEncounter {
    static final long WARNING_MS = 6_000L;
    static final long COOLDOWN_MS = 120_000L;
    static final long RETURN_MS = 30_000L;

    record Alert(UUID starter, boolean firstNotice, long remainingMs) {}
    private UUID starter;
    private long due;
    private boolean failedVisit;
    private final Map<UUID,String> notices = new HashMap<>();

    void retain(Set<UUID> inside) {
        notices.keySet().retainAll(inside);
        if (inside.isEmpty()) failedVisit=false;
        if (starter != null && !inside.contains(starter)) reset();
    }
    boolean announce(UUID id, String state) {
        return !state.equals(notices.put(id, state));
    }
    void reset() { starter = null; due = 0; }
    void failed() { reset(); failedVisit=true; }
    boolean blocked() { return failedVisit; }
    long remaining(long now) { return Math.max(0, due - now); }
    Alert observe(List<UUID> eligible, long now) {
        if (failedVisit || eligible.isEmpty()) { reset(); return null; }
        boolean first = starter == null || !eligible.contains(starter);
        if (first) {
            starter = eligible.getFirst();
            due = now + WARNING_MS;
        }
        return new Alert(starter, first, remaining(now));
    }
    static long remainingCooldown(long startsAt, long now) {
        return startsAt <= 0 ? 0 : Math.max(0, COOLDOWN_MS - (now - startsAt));
    }
    static boolean open(boolean authored, int floor, boolean chapter, boolean exitKnown) {
        return authored && floor == 0 && !chapter && exitKnown;
    }
    static Map<String,Object> details(Map<?,?> encounter, Map<?,?> lifecycle) {
        var details = new java.util.LinkedHashMap<String,Object>();
        if (encounter != null) encounter.forEach((key,value)->details.put((String)key,value));
        lifecycle.forEach((key,value)->details.put((String)key,value));
        return details;
    }

    // Fixed shore/trail positions apply only to the surveyed maps. Never use
    // them for another realm or a relocated encounter sharing a catalogue ID.
    static List<Integer> surveyedExit(String id, String world, List<Integer> entry) {
        if ("illager_camp".equals(id) && "world".equals(world) && entry.equals(List.of(-1645,65,-2547)))
            return List.of(-1673,68,-2528);
        if ("sunken_dynasty".equals(id) && "aincrad".equals(world) && entry.equals(List.of(-259,63,386)))
            return List.of(-275,64,489);
        return List.of();
    }
}
