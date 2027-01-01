package local.tlmcompat.hybrid;

/** Choose the recovery anchor only. Existing identity, time and landing checks still apply. */
enum CompanionRespawnRoute {
    WAIT, OWNER, LOCAL;

    static CompanionRespawnRoute select(boolean hosted, boolean present, boolean online,
                                        boolean dead, boolean spectator) {
        if (!present) return hosted ? LOCAL : WAIT;
        if (!online || dead) return WAIT;
        if (spectator) return hosted ? LOCAL : WAIT;
        return OWNER;
    }
}
