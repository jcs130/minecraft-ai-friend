package local.tlmcompat.hybrid;

/** Fast choice among equipment already validated by the native tasks and RPG. */
final class GuardTactics {
    private GuardTactics() {}
    static final int RANGE = 16;
    static boolean engaged(double squared,boolean incoming,boolean encounter) {
        return squared>=0 && squared<=RANGE*RANGE && (squared<=64 || incoming || encounter);
    }
    static boolean preferContact(double squared,boolean airborne,boolean previousMelee){
        return !airborne && squared>=0 && squared<=(previousMelee?16:9);
    }
    static boolean canResume(long prior,long current,boolean active,boolean owner,boolean atAnchor,
            boolean manual,boolean idle){
        return prior==current && active && owner && !atAnchor && !manual && idle;
    }
}
