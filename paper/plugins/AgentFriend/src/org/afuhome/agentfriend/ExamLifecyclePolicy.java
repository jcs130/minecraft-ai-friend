package org.afuhome.agentfriend;

import java.util.Set;

/** Result evidence survives travel; only a continuous measurement needs suspension. */
final class ExamLifecyclePolicy {
    private ExamLifecyclePolicy() { }
    // An expiry field is required in the persisted v1 ledger and by rollback builds.
    // Keep it an exact JS-safe epoch for old readers. Never present this sentinel as a deadline.
    static final long NO_DEADLINE = 253_402_300_799_999L;

    static boolean mayContinueHousing(String state, String reason, long began, long deadline, long now) {
        return (state.equals("active") || state.equals("ready")) && !reason.equals("timeout")
                && began > 0 && began <= now && now < deadline && deadline != NO_DEADLINE;
    }
    static boolean durable(String primitive) {
        return Set.of("contract_record", "native_lesson").contains(primitive);
    }
    static boolean timedOut(String state, String reason, long expiresAt, long now) {
        return now >= expiresAt && (state.equals("active") || state.equals("ready")
                || state.equals("interrupted") && reason.equals("timeout"));
    }

    static boolean resumable(String primitive, String state, String reason, long expiresAt, long now) {
        if(!state.equals("interrupted") || now>=expiresAt)return false;
        if(durable(primitive))return Set.of("teleport", "world_changed", "logout", "server_restart").contains(reason);
        return Set.of("flight_route", "leap_route").contains(primitive)
                && Set.of("teleport", "world_changed", "logout", "server_restart", "sampling_gap", "impossible_displacement").contains(reason);
    }
}
