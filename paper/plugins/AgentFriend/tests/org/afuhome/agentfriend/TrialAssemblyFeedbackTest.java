package org.afuhome.agentfriend;

import java.util.Map;
import java.util.UUID;
import java.util.Set;
import java.util.List;
import com.google.gson.JsonParser;

public final class TrialAssemblyFeedbackTest {
    private static int checks;
    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
        checks++;
    }
    public static void main(String[] args) {
        UUID starter = UUID.randomUUID(), absent = UUID.randomUUID(), hidden = UUID.randomUUID(), visitor = UUID.randomUUID();
        var party = JsonParser.parseString("{\"inParty\":true,\"members\":[\"" + absent + "\",\"" + hidden + "\",null,{}]}").getAsJsonObject();
        var roster = TrialGuide.acceptedParty(starter, party);
        check(roster.equals(Set.of(starter,absent,hidden)), "approved roster only");
        check(TrialGuide.absent(starter,roster,List.of(starter,visitor)).equals(Set.of(absent,hidden)), "visitor cannot fill seat");
        var rows = TrialAssemblyFeedback.absentees(Map.of(absent,"OtherPlayer",hidden,""));
        check(rows.size() == 2, "absent rows kept separate");
        check(!rows.toString().contains(hidden.toString()), "hidden or disconnected participant not identified");
        for (var el : rows) {
            var row = el.getAsJsonObject();
            check(!row.get("canEnterOnConfirmation").getAsBoolean(), "missing member stays put");
            check(!row.getAsJsonObject("companion").get("eligibleToFollow").getAsBoolean(), "no unaccompanied seat");
            check(row.has("name") == row.get("reason").getAsString().equals("not_on_platform"), "visible only");
            check(!row.has("x") && !row.has("y") && !row.has("z") && !row.has("world") && !row.has("position"), "location private");
        }
        check(TrialAssemblyFeedback.solo(1,1,2), "name solo risk with missing members");
        check(TrialAssemblyFeedback.solo(1,2,0), "ineligible teammate");
        check(!TrialAssemblyFeedback.solo(2,2,1), "two eligible even if missing another");
        check(!TrialAssemblyFeedback.solo(1,1,0), "deliberate solo");
        check(!TrialAssemblyFeedback.solo(0,1,2), "blocked");
        check(TrialAssemblyFeedback.companion("eligible_to_follow").get("eligibleToFollow").getAsBoolean(), "precheck");
        for (String reason : List.of("no_registered_partner","body_unavailable","managed_movement","not_following",
                "out_of_range","not_authorized","owner_unavailable","owner_not_checked_in")) {
            var item = TrialAssemblyFeedback.companion(reason);
            check(!item.get("eligibleToFollow").getAsBoolean() && item.get("reason").getAsString().equals(reason), reason);
        }
        for (String reason : new String[]{null,"unknown private bytes","unverified"}) {
            var item = TrialAssemblyFeedback.companion(reason);
            check(!item.has("eligibleToFollow") && item.get("reason").getAsString().equals("unverified"), "unknown bridge");
        }
        var reminders = new TrialAssemblyFeedback.Reminders();
        check(reminders.reserve(absent,100,145), "single notification");
        check(!reminders.reserve(absent,102,147), "no duplicate or other leader spam");
        check(!reminders.reserve(hidden,145,145), "no expired reminder");
        check(reminders.reserve(absent,145,190), "new opportunity");
        var notice = TrialAssemblyFeedback.reminder(190);
        check(notice.get("event").getAsString().equals("trial_assembly") && notice.get("requiresSelfCheckIn").getAsBoolean(), "party event");
        check(!notice.has("joinCommand") && !notice.has("confirmationId") && !notice.has("partyId") && !notice.has("position"), "no consent or location leaked");
        System.out.println("TrialAssemblyFeedbackTest: " + checks + " passed");
    }
}
