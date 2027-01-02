package org.qiandengji.villagerquests;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.bukkit.util.BoundingBox;
import org.qiandengji.villagerquests.BodyReceiptLedger.Entry;
import org.qiandengji.villagerquests.BodyReceiptLedger.Status;

/** No server, mocks, entities or QA probes: pure protocol rules and the real atomic receipt ledger. */
public final class VillagerBodyProtocolTest {
    private static int checks;

    public static void main(String[] args) throws Exception {
        textAudience();
        voiceFailureClassification();
        rules();
        deliveryRange();
        deliverySettlement();
        ledger();
        System.out.println("passed=true checks=" + checks);
    }

    private static void voiceFailureClassification() {
        Throwable transientTarget = new IllegalArgumentException("VILLAGER_VOICE_BODY_UNAVAILABLE");
        Throwable wrappedTransient = new java.lang.reflect.InvocationTargetException(transientTarget);
        check(VillagerBodyPort.unwrapVoiceFailure(wrappedTransient) == transientTarget,
                "InvocationTargetException unwraps to target cause");
        check("IllegalArgumentException: VILLAGER_VOICE_BODY_UNAVAILABLE".equals(VillagerBodyPort.describeVoiceFailure(wrappedTransient)),
                "safe error code token is included in diagnostic");
        check(VillagerBodyPort.isTransientVoiceBodyUnavailable(wrappedTransient),
                "VILLAGER_VOICE_BODY_UNAVAILABLE is recognized as transient per-body state");

        Throwable mismatch = new java.lang.reflect.InvocationTargetException(new IllegalArgumentException("VILLAGER_VOICE_IDENTITY_MISMATCH"));
        check("IllegalArgumentException: VILLAGER_VOICE_IDENTITY_MISMATCH".equals(VillagerBodyPort.describeVoiceFailure(mismatch)),
                "identity mismatch code is preserved");
        check(!VillagerBodyPort.isTransientVoiceBodyUnavailable(mismatch),
                "identity mismatch is NOT treated as transient body unavailability");

        Throwable noisy = new java.lang.reflect.InvocationTargetException(new IllegalStateException("contains spaces and uuid 00000000-0000-0000-0000-000000000000"));
        check("IllegalStateException".equals(VillagerBodyPort.describeVoiceFailure(noisy)),
                "free-form exception message is omitted from log summary");
        check("NoSuchMethodException".equals(VillagerBodyPort.describeVoiceFailure(new NoSuchMethodException("nearbyVillagerAudience"))),
                "direct reflective failure reports its class name");

        // Verify shared transient vs global warning latch policy used by both nearbyAudience() and bindInbox()
        VillagerBodyPort.VoiceWarningState state = new VillagerBodyPort.VoiceWarningState();
        check(state.shouldLog("resident-a", wrappedTransient), "first transient failure for resident-a logs once");
        check(!state.shouldLog("resident-a", wrappedTransient), "repeat transient failure for resident-a is throttled");
        check(!state.isGlobalWarned(), "transient failure must NOT latch global voiceWarning");
        check(state.shouldLog("resident-b", wrappedTransient), "transient failure for another resident still logs once");
        check(state.shouldLog("resident-a", mismatch), "non-transient failure is NOT suppressed by earlier transient failures");
        check(state.isGlobalWarned(), "non-transient failure latches global voiceWarning");
        check(!state.shouldLog("resident-b", new NoSuchMethodException("bindVillagerInbox")), "duplicate non-transient failure is suppressed");
        state.markRecovered("resident-a");
        check(!state.isGlobalWarned(), "recovery resets global voiceWarning latch");
        check(!state.isResidentTransient("resident-a") && state.isResidentTransient("resident-b"),
                "recovery clears only the recovered resident transient latch");
        check(state.shouldLog("resident-a", wrappedTransient), "recovered resident can report a fresh transient outage");
        state.resetAll();
        check(!state.isGlobalWarned() && !state.isResidentTransient("resident-a") && !state.isResidentTransient("resident-b"),
                "resetAll clears global and per-resident latches");
    }

    private static void deliveryRange() {
        check(GuildBoard.allowsDistance(16, 6), "delivery at four blocks");
        check(GuildBoard.allowsDistance(36, 6), "boundary inclusive");
        check(!GuildBoard.allowsDistance(Math.nextUp(36.0), 6), "outside six");
        check(!GuildBoard.allowsDistance(35 + 4, 6), "vertical distance matters");
        check(GuildBoard.allowsDistance(2.25, 1.5), "fractional radius");
        check(!GuildBoard.allowsDistance(16, 3.99), "use configured radius");
        check(!GuildBoard.allowsDistance(Double.NaN, 6) && !GuildBoard.allowsDistance(1, Double.POSITIVE_INFINITY)
                && !GuildBoard.allowsDistance(1, -6), "invalid coordinates or radius");
        check(!GuildBoard.withinDeliveryRange(null, null, 6), "missing resident never deliverable");
    }

    private static void deliverySettlement() {
        int[] slot = {2};
        int[] payouts = {0};
        Runnable grant = () -> {
            check(slot[0] == 0, "the last two bread must be removed before the grant");
            slot[0] = -2; // reward reuses the vacated slot
            payouts[0]++;
        };
        check(Listeners.finishDelivery(2, 2, n -> slot[0] = n, grant), "complete delivery");
        check(slot[0] == -2 && payouts[0] == 1, "reward survives completion");
        check(!Listeners.finishDelivery(2, 0, n -> slot[0] = n, grant), "unchanged on replay");
        check(!Listeners.finishDelivery(2, 3, n -> slot[0] = n, grant), "reject overdraw");
        check(slot[0] == -2 && payouts[0] == 1, "no write or payment after denial");
        check(Listeners.finishDelivery(5, 3, n -> slot[0] = n,
                () -> check(slot[0] == 2, "only actual count removed")), "surplus preserved");
        try {
            Listeners.finishDelivery(1, 1, n -> { throw new IllegalStateException("inventory"); }, grant);
            throw new AssertionError("debit failure was swallowed");
        } catch (IllegalStateException expected) {
            check(payouts[0] == 1 && slot[0] == 2, "no grant on debit failure");
        }
    }

    private static JsonArray offered(boolean counter) {
        return VillagerBodyPort.tools(counter).get(0).getAsJsonObject().getAsJsonObject("inputSchema")
                .getAsJsonObject("properties").getAsJsonObject("action").getAsJsonArray("enum");
    }

    private static void textAudience() {
        var players = new JsonArray();
        VillagerBodyPort.markTextAudience(players, () -> { throw new AssertionError("empty scene must not query voice"); });
        String a = UUID.randomUUID().toString(), b = UUID.randomUUID().toString();
        for (String id : List.of(a, b)) {
            var row = new JsonObject();
            row.addProperty("uuid", id);
            players.add(row);
        }
        int[] calls = {0};
        VillagerBodyPort.markTextAudience(players, () -> {
            calls[0]++;
            return List.of(b, UUID.randomUUID().toString());
        });
        check(calls[0] == 1, "one audience query for all nearby players");
        check(players.size() == 2 && players.get(0).getAsJsonObject().get("uuid").getAsString().equals(a),
                "no new identities or lost presence");
        check(!players.get(0).getAsJsonObject().get("canHearNearbyText").getAsBoolean()
                && players.get(1).getAsJsonObject().get("canHearNearbyText").getAsBoolean(), "intersection by UUID");
        VillagerBodyPort.markTextAudience(players, () -> List.of(a));
        check(players.get(0).getAsJsonObject().get("canHearNearbyText").getAsBoolean()
                && !players.get(1).getAsJsonObject().get("canHearNearbyText").getAsBoolean(), "audience changes refresh immediately");
    }

    private static void rules() {
        String name = "spawn-trade-guide";
        check(GuidePatrol.marked(name, java.util.Set.of(name, "qd_spawn_guide")), "post and role");
        check(!GuidePatrol.marked(name, java.util.Set.of(name)), "requires marker");
        check(!GuidePatrol.marked("spawn-skill-guide", java.util.Set.of(name,"qd_spawn_guide")), "same role");
        check(!GuidePatrol.marked("guild", java.util.Set.of("guild","qd_spawn_guide")), "no generic posts");
        check(GuidePatrol.frozen(0,0,0), "legacy zero");
        check(!GuidePatrol.frozen(0.5,0,1), "do not override debuffs");
        check(!GuidePatrol.frozen(0,0,1), "do not stack");
        check(!GuidePatrol.frozen(0,0.2,0), "do not speed up");
        check(GuidePatrol.nearPost(3,2,4,5), "at post boundary");
        check(!GuidePatrol.nearPost(3,0,4.01,5), "too far");
        check(!GuidePatrol.nearPost(3,3,4,5), "wrong floor");
        var observation = VillagerBodyPort.BodyAccess.OBSERVE;
        var bindingAccess = VillagerBodyPort.BodyAccess.BIND;
        var actionAccess = VillagerBodyPort.BodyAccess.ACT;
        check(bindingAccess.allows(true, true, false), "healthy sleeping body may bind for observation");
        check(observation.allows(true, true, false), "sleeping body may be observed");
        check(!actionAccess.allows(true, true, false), "sleeping body cannot act");
        check(actionAccess.allows(true, false, false), "same body can act after waking");
        check(!bindingAccess.allows(false, true, false) && !actionAccess.allows(false, false, false),
                "disabled AI blocks both binding and actions");
        check(!bindingAccess.allows(true, true, true) && !actionAccess.allows(true, false, true),
                "trading blocks both binding and actions");

        JsonArray counter = offered(true), ordinary = offered(false);
        check(counter.toString().equals("[\"context\",\"inbox\",\"speak\",\"receipt\"]"),
                "counter lease keeps speech and receipt reads, not navigation");
        check(ordinary.toString().contains("\"walk\",\"speak\",\"stop\""), "normal villager keeps original walk and stop");
        var boundary = VillagerBodyRules.walk(0, 64, 0, 32, 64, 0, -64, 320, true);
        check(boundary.allowed(), "exactly 32 blocks is allowed");
        check(!VillagerBodyRules.walk(0, 64, 0, 32.01, 64, 0, -64, 320, true).allowed(), "over 32 blocks is rejected");
        check(!VillagerBodyRules.walk(0, 64, 0, Double.NaN, 64, 0, -64, 320, true).allowed(), "NaN target is rejected");
        check(!VillagerBodyRules.walk(0, 64, 0, 1, 321, 0, -64, 320, true).allowed(), "outside world height is rejected");
        check(!VillagerBodyRules.walk(0, 64, 0, 1, 64, 0, -64, 320, false).allowed(), "unloaded target chunk is rejected");
        var full = List.of(new BoundingBox(0, 0, 0, 1, 1, 1));
        var slab = List.of(new BoundingBox(0, 0, 0, 1, 0.5, 1));
        var fence = List.of(new BoundingBox(0.375, 0, 0.375, 0.625, 1.5, 0.625));
        check("target_feet_blocked".equals(VillagerBodyPort.walkObstacle(full, List.of())), "full-block target feet are refused");
        check("target_head_blocked".equals(VillagerBodyPort.walkObstacle(List.of(), full)), "full-block target head is refused");
        check(VillagerBodyPort.walkObstacle(List.of(), List.of()) == null, "clear target is eligible for vanilla navigation");
        check(VillagerBodyPort.walkObstacle(slab, fence) == null, "partial collision is left to vanilla navigation");
        check(VillagerBodyRules.near(0, 64, 0, 2, 64, 0).allowed(), "measured arrival tolerance is inclusive");
        check(!VillagerBodyRules.near(0, 64, 0, 2.01, 64, 0).allowed(), "distance alone never completes a walk");
        check(VillagerBodyRules.LEASE_MS == 30_000 && VillagerBodyRules.WALK_TIMEOUT_MS == 20_000, "lease and walk deadlines match protocol");
        check(VillagerBodyRules.leaseActive(30_000, 29_999), "lease is active before timeout");
        check(VillagerBodyRules.leaseActive(30_000, 30_000), "lease is active at the exact deadline");
        check(!VillagerBodyRules.leaseActive(30_000, 30_001), "expired lease cannot be renewed by a late call");
        check(VillagerBodyRules.walkObservation(true, 19_999, 20_000).arrived(), "measured arrival before deadline completes");
        var late = VillagerBodyRules.walkObservation(true, 20_000, 20_000);
        check(late.terminal() && !late.arrived() && "timeout".equals(late.status()), "late observation cannot fake on-time arrival");
        check(!VillagerBodyRules.walkObservation(false, 10_000, 20_000).terminal(), "walk remains accepted while still moving");
        check(!VillagerBodyRules.fresh(25_000, 50_000), "event at 25s is no longer fresh");
        check(!VillagerBodyRules.fresh(24_999, 50_000), "event older than 25s is rejected");
        check(!VillagerBodyRules.fresh(51_002, 50_000), "future event beyond clock skew is rejected");

        JsonObject request = new JsonObject();
        request.addProperty("requestId", "original-1");
        JsonObject arguments = new JsonObject();
        arguments.addProperty("action", "stop");
        arguments.addProperty("requestId", "original-1");
        check("original-1".equals(VillagerBodyRules.operationId(request, arguments)), "matching write request IDs are accepted");
        arguments.addProperty("requestId", "other");
        check(VillagerBodyRules.operationId(request, arguments) == null, "mismatched write request IDs are rejected");
        arguments.addProperty("requestId", "original-1");

        JsonObject first = new JsonObject(), second = new JsonObject();
        first.add("b", arguments); first.addProperty("a", "body");
        second.addProperty("a", "body"); second.add("b", arguments.deepCopy());
        check(VillagerBodyRules.fingerprint(first).equals(VillagerBodyRules.fingerprint(second)), "fingerprint ignores JSON member order");
        second.addProperty("generation", "different");
        check(!VillagerBodyRules.fingerprint(first).equals(VillagerBodyRules.fingerprint(second)), "fingerprint binds immutable arguments");

        JsonObject cursor = new JsonObject();
        check(VillagerBodyRules.cursor(cursor) == 0, "missing cursor starts at zero");
        cursor.addProperty("cursor", 2.0);
        check(VillagerBodyRules.cursor(cursor) == 2, "integral numeric cursor is accepted");
        cursor.addProperty("cursor", 2.5);
        check(VillagerBodyRules.cursor(cursor) == -1, "fractional cursor is rejected");
        cursor.addProperty("cursor", -1);
        check(VillagerBodyRules.cursor(cursor) == -1, "negative cursor is rejected");

        UUID body = UUID.randomUUID(), controller = UUID.randomUUID();
        JsonArray rows = new JsonArray();
        JsonObject binding = new JsonObject();
        binding.addProperty("residentId", "qinghe");
        binding.addProperty("bodyId", body.toString());
        binding.addProperty("controllerId", controller.toString());
        rows.add(binding);
        check(VillagerBodyRules.bindings(rows).size() == 1, "canonical native binding is parsed");
        binding.addProperty("bodyId", "not-a-uuid");
        try {
            VillagerBodyRules.bindings(rows);
            throw new AssertionError("non-UUID binding must fail");
        } catch (IllegalArgumentException expected) {
            checks++;
        }
    }

    private static void ledger() throws Exception {
        Path root = Files.createTempDirectory("villager-body-ledger-test-");
        try {
            Path directory = root.resolve("receipts");
            BodyReceiptLedger ledger = new BodyReceiptLedger(directory);
            ledger.load();
            JsonObject data = new JsonObject();
            data.addProperty("measuredArrival", true);
            Entry accepted = entry("walk-1", Status.ACCEPTED, false, new JsonObject());
            check(ledger.put(accepted), "accepted receipt is durable");
            Entry completed = entry("walk-1", Status.COMPLETED, true, data);
            check(ledger.put(completed), "terminal observation updates the same original operation");
            try (var files = Files.list(directory)) {
                check(files.filter(path -> path.toString().endsWith(".json")).count() == 1, "one operation has one atomic receipt file");
            }
            BodyReceiptLedger restarted = new BodyReceiptLedger(directory);
            restarted.load();
            Entry recovered = restarted.get("walk-1");
            check(recovered != null && recovered.status() == Status.COMPLETED && recovered.terminal(), "terminal receipt survives restart");
            check(!recovered.toJson().get("retryAllowed").getAsBoolean(), "receipts never authorize retry");
            check(recovered.data().getAsJsonObject().get("measuredArrival").getAsBoolean(), "measured arrival evidence survives restart");
            check(restarted.put(recovered), "repeating an identical terminal receipt is idempotent");
            Entry overwrite = new Entry(recovered.residentId(), recovered.bodyId(), recovered.controllerId(), recovered.generation(),
                    recovered.operationId(), recovered.action(), Status.FAILED, true, recovered.observedAt() + 1,
                    new JsonObject(), recovered.fingerprint());
            try {
                restarted.put(overwrite);
                throw new AssertionError("terminal receipt overwrite must fail");
            } catch (IOException expected) {
                check(restarted.get("walk-1").status() == Status.COMPLETED, "failed overwrite leaves the original terminal receipt intact");
            }

            Entry interrupted = entry("walk-2", Status.ACCEPTED, false, new JsonObject());
            check(restarted.put(interrupted), "second accepted walk is durable");
            BodyReceiptLedger interruptedRestart = new BodyReceiptLedger(directory);
            interruptedRestart.load();
            Entry unknown = interruptedRestart.get("walk-2");
            check(unknown.status() == Status.UNKNOWN && unknown.terminal(), "interrupted walk becomes terminal unknown, never completed");
            check(unknown.data().getAsJsonObject().get("interrupted").getAsBoolean(), "restart interruption is explicit");

            Path corrupt = directory.resolve("corrupt.json");
            Files.writeString(corrupt, "{broken", StandardCharsets.UTF_8);
            BodyReceiptLedger damaged = new BodyReceiptLedger(directory);
            try {
                damaged.load();
                throw new AssertionError("damaged receipt must fail closed");
            } catch (IOException expected) {
                check(damaged.get("walk-1") == null && damaged.get("walk-2") == null,
                        "damaged ledger does not authorize any replay");
            }
            try {
                damaged.put(accepted);
                throw new AssertionError("a failed load must not allow a durable receipt to be overwritten");
            } catch (IOException expected) {
                checks++;
            }
            Files.writeString(corrupt, "x".repeat(1_048_577), StandardCharsets.UTF_8);
            expectUnavailable(interruptedRestart, "oversized receipt");
            Files.writeString(corrupt, completed.toJson().toString(), StandardCharsets.UTF_8);
            expectUnavailable(interruptedRestart, "duplicate operation id");
            Files.delete(corrupt);
            interruptedRestart.load();
            check(interruptedRestart.get("walk-1").status() == Status.COMPLETED
                    && interruptedRestart.get("walk-2").status() == Status.UNKNOWN,
                    "a clean reload restores the original outcomes without replay");
            check(interruptedRestart.put(interruptedRestart.get("walk-1")), "writes reopen after verified reload");
        } finally {
            try (var paths = Files.walk(root)) {
                for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
            }
        }
    }

    private static void expectUnavailable(BodyReceiptLedger ledger, String reason) throws Exception {
        try {
            ledger.load();
            throw new AssertionError("load should fail on " + reason);
        } catch (IOException expected) {
            check(ledger.get("walk-1") == null && ledger.get("walk-2") == null,
                    "no stale or partial receipts after " + reason);
        }
    }

    private static Entry entry(String operation, Status status, boolean terminal, JsonObject data) {
        return new Entry("qinghe", UUID.nameUUIDFromBytes(("body:" + operation).getBytes(StandardCharsets.UTF_8)).toString(),
                UUID.nameUUIDFromBytes(("controller:" + operation).getBytes(StandardCharsets.UTF_8)).toString(),
                UUID.nameUUIDFromBytes(("generation:" + operation).getBytes(StandardCharsets.UTF_8)).toString(),
                operation, "walk", status, terminal, System.currentTimeMillis(), data, "fingerprint-" + operation);
    }

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }
}
