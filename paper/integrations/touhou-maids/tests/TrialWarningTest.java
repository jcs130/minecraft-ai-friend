package local.tlmcompat.hybrid;

import java.util.UUID;

public final class TrialWarningTest {
    private static int checks;
    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
        checks++;
    }
    public static void main(String[] args) {
        var owner = UUID.randomUUID();
        String room = "tower:one:3:0";
        var w = new TrialWarning(owner, room, 0);
        check(TrialWarning.matches("callout_owner_low_hp_1800000000"), "native operation");
        for (var key : new String[]{null,"owner_low_hp","callout_owner_low_hp_","callout_rescue_start_10","callout_floor_enter_10","ordinary_reply"})
            check(!TrialWarning.matches(key), "do not suppress ordinary speech");
        check(w.stale(owner,room,35,100,1,false).isEmpty(), "exact threshold");
        check(w.stale(owner,room,35.1,100,1,false).equals("warning_health_changed"), "healed");
        check(w.stale(owner,room,92.5,92.5,56_069_000_000L,false).equals("warning_health_changed"), "full after floor clear");
        check(w.stale(owner,"",15,100,1,false).equals("warning_scene_changed"), "cleared");
        check(w.stale(owner,"tower:one:4:1",1,93,1,false).equals("warning_scene_changed"), "low again on next floor");
        check(w.stale(owner,"tower:two:3:0",1,93,1,false).equals("warning_scene_changed"), "new run same floor");
        check(w.stale(owner,"tower:one:3:1",1,93,1,false).equals("warning_scene_changed"), "new room generation");
        check(w.stale(UUID.randomUUID(),room,1,93,1,false).equals("warning_owner_changed"), "different owner");
        check(w.stale(owner,room,1,93,3_999_999_999L,false).isEmpty(), "ready in time");
        for (long wait : new long[]{4_000_000_000L,23_030_000_000L,56_069_000_000L})
            check(w.stale(owner,room,1,93,wait,false).equals("warning_expired"), "stale queued or prepared audio");
        check(w.stale(owner,room,1,93,5_000_000_000L,true).isEmpty(), "valid ongoing voice");
        check(!w.stale(owner,room,93,93,5_000_000_000L,true).isEmpty(), "stop if healed during playback");
        check(!w.stale(owner,"",1,93,5_000_000_000L,true).isEmpty(), "stop on clear");
        for (double value : new double[]{0,-1,Double.NaN,Double.POSITIVE_INFINITY}) {
            check(!w.stale(owner,room,value,93,1,false).isEmpty(), "invalid health");
            check(!w.stale(owner,room,1,value,1,false).isEmpty(), "invalid maximum");
        }
        check(!new TrialWarning(owner,"",0).stale(owner,"",1,93,1,false).isEmpty(), "legacy bridge has no scene proof");
        System.out.println("TrialWarningTest: " + checks + " passed");
    }
}
