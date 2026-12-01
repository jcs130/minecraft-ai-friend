package org.afuhome.agentfriend;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

public final class WaypointTravelReceiptTest {
    private static final UUID OWNER = UUID.fromString("525e189a-2ec9-4d3a-9ef8-f84e372f1944");
    private static final UUID OTHER = UUID.fromString("bbdaa52e-aaba-47b9-9c84-bfc64f41dd36");
    private static final WaypointTravelReceipt.Arrival ARRIVAL =
            new WaypointTravelReceipt.Arrival("minecraft:overworld", -488.5, 67, -497.5);
    private static int checks;

    private static void check(boolean accepted, String message) {
        if (!accepted) throw new AssertionError(message);
        checks++;
    }

    public static void main(String[] args) throws IOException {
        Path directory = Files.createTempDirectory("waypoint-travel-receipt");
        var ledger = new WaypointTravelReceipt(directory);
        UUID original = UUID.randomUUID();
        check(ledger.begin(OWNER, original, "guild").dispatch(), "First correctly scoped request dispatches");
        Path row = directory.resolve(OWNER.toString()).resolve(original + ".json");
        check(Files.isRegularFile(row), "Admission persisted before dispatch");
        String beforeRead = Files.readString(row);
        check(ledger.get(OWNER, original).state() == WaypointTravelReceipt.State.PENDING, "Original is pending");
        check(beforeRead.equals(Files.readString(row)), "Readback never edits the admitted request");
        check(!ledger.begin(OWNER, original, "guild").dispatch(), "Same ID does not dispatch again");
        var conflict = ledger.begin(OWNER, original, "arena");
        check(!conflict.dispatch() && conflict.receipt().reason().equals("request_id_conflict"), "Different target rejects");
        check(ledger.get(OWNER, original).target().equals("guild"), "Conflicting retry never replaces the original row");
        var foreign = ledger.get(OTHER, original);
        check(foreign.state() == WaypointTravelReceipt.State.UNKNOWN && foreign.target() == null
                && foreign.reason().equals("request_not_found"), "Foreign read never discloses target or result");
        UUID busyId = UUID.randomUUID();
        var busy = ledger.begin(OWNER, busyId, "arena");
        check(!busy.dispatch() && original.equals(busy.receipt().activeRequestId()), "New ID while busy names only the owner's original");
        var completed = ledger.finish(OWNER, original, WaypointTravelReceipt.State.ARRIVED, "ok", 6, ARRIVAL);
        check(completed.arrival().equals(ARRIVAL) && completed.spentMana() == 6
                && completed.message().get("terminal").getAsBoolean(), "Actual server arrival and exact mana are terminal");
        check(!ledger.begin(OWNER, busyId, "arena").dispatch(), "Lost busy acknowledgement does not become a later dispatch");
        check(!ledger.begin(OWNER, original, "guild").dispatch(), "Lost success acknowledgement does not repeat debit");
        var reopened = new WaypointTravelReceipt(directory);
        check(completed.equals(reopened.get(OWNER, original)), "Restart restores the original terminal result");

        UUID next = UUID.randomUUID();
        check(ledger.begin(OWNER, next, "personal:guild_supplies").dispatch(), "New intent can dispatch after settlement");
        check(completed.equals(ledger.finish(OWNER, original, WaypointTravelReceipt.State.DENIED, "timeout", 0, null)),
                "Stale timeout cannot overwrite earlier success");
        check(ledger.get(OWNER, next).state() == WaypointTravelReceipt.State.PENDING,
                "Stale callback cannot modify the later active request");
        check(reopened.get(OWNER, next).state() == WaypointTravelReceipt.State.UNKNOWN,
                "Observed pending after restart is unknown");
        check(!reopened.begin(OWNER, next, "personal:guild_supplies").dispatch(), "Unresolved request is never replayed after restart");
        ledger.disconnect(OWNER, true);
        check(ledger.get(OWNER, next).reason().equals("disconnected") && ledger.get(OWNER, next).spentMana() == 0,
                "Disconnect before move reports a known no-charge denial");
        UUID failed = UUID.randomUUID();
        check(ledger.begin(OWNER, failed, "shared:abc123").dispatch(), "Independent request after disconnect can dispatch");
        ledger.disconnect(OWNER, false);
        check(ledger.get(OWNER, failed).state() == WaypointTravelReceipt.State.UNKNOWN,
                "Disconnect at teleport boundary stays unknown without a charge claim");

        for (String invalid : new String[]{"../../config", "1-1-1-1-1", original + "/more"}) {
            try {
                WaypointTravelReceipt.id(invalid);
                throw new AssertionError("Accepted noncanonical request ID");
            } catch (IllegalArgumentException expected) {
                checks++;
            }
        }
        check(WaypointTravelReceipt.id(original.toString().toUpperCase(java.util.Locale.ROOT)).equals(original),
                "Hex case resolves to the same request UUID");
        Path unavailable = Files.createFile(directory.resolve("occupied"));
        var broken = new WaypointTravelReceipt(unavailable);
        try {
            broken.begin(OWNER, UUID.randomUUID(), "arena");
            throw new AssertionError("Storage failure permitted game action");
        } catch (IOException expected) {
            checks++;
        }
        System.out.println("Waypoint travel receipts: " + checks + " checks passed");
    }
}
