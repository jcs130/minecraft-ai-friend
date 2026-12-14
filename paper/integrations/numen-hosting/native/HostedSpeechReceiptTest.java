package dev.god.godvoice;

import com.dwinovo.numen.api.brain.HostedSpeech;
import com.dwinovo.numen.api.entity.HostedActionReceipts;
import com.google.gson.JsonObject;
import net.minecraft.server.MinecraftServer;

import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

/** Synthetic, no player profiles or production logs. Run via test-speech.py. */
public final class HostedSpeechReceiptTest {
    private static final MinecraftServer GAME = new MinecraftServer();
    private static final UUID BODY = UUID.randomUUID();
    private static final String WORLD = "minecraft:aincrad";
    private static int checks;

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("Hosted speech check " + (checks + 1));
        checks++;
    }

    private static JsonObject dispatch(String id, BooleanSupplier bound, Runnable call) {
        var receipt = new JsonObject();
        receipt.addProperty("id", id);
        HostedSpeech.dispatch(GAME, BODY, WORLD, bound, call, receipt);
        return receipt;
    }

    private static void noLink(JsonObject receipt) {
        check(receipt.keySet().equals(Set.of("id")));
    }

    private static void linked(JsonObject receipt, JsonObject row) {
        String event = row.get("id").getAsString();
        check(row.keySet().equals(Set.of("id", "source", "body", "createdAt")));
        check(event.startsWith("speech-") && event.equals(receipt.get("hostedSpeechId").getAsString()));
        check(receipt.get("id").equals(receipt.get("operationId")));
        check(BODY.toString().equals(receipt.get("speakerUuid").getAsString()));
        check(WORLD.equals(receipt.get("worldKey").getAsString()));
        check(NpcDialoguePolicy.speechId(BODY, event).toString().equals(receipt.get("speechRequestId").getAsString()));
        check(!receipt.has("delivery") && !receipt.has("sent") && !receipt.has("actualHearingVerified"));
    }

    public static void main(String[] args) throws Exception {
        Runnable say = () -> HostedSpeech.said(GAME, BODY, "same synthetic phrase");
        say.run(); // An old row must never be mistaken for the new reply.
        noLink(dispatch("missing-1", () -> true, () -> {}));
        noLink(dispatch("wrong-body", () -> true, () -> HostedSpeech.said(GAME, UUID.randomUUID(), "other")));
        noLink(dispatch("wrong-server", () -> true, () -> HostedSpeech.said(new MinecraftServer(), BODY, "other")));
        noLink(dispatch("ambiguous", () -> true, () -> { say.run(); say.run(); }));
        noLink(dispatch("misbound", () -> false, say));
        var samples = new AtomicInteger();
        noLink(dispatch("changed-world", () -> samples.getAndIncrement() == 0, say));
        try {
            dispatch("failed-1", () -> true, () -> { say.run(); throw new IllegalStateException("fixture"); });
            throw new AssertionError("Unexpected recovery");
        } catch (IllegalStateException expected) {
            check("fixture".equals(expected.getMessage()));
        }
        noLink(dispatch("missing-2", () -> true, () -> {}));
        try {
            CompletableFuture.runAsync(() -> dispatch("worker-1", () -> true, say)).get();
            throw new AssertionError("Worker thread admitted");
        } catch (ExecutionException expected) {
            check(expected.getCause() instanceof IllegalStateException);
        }

        int start = HostedSpeech.read(BODY).size();
        var inner = new JsonObject[1];
        var outer = dispatch("original-1", () -> true, () -> {
            inner[0] = dispatch("original-2", () -> true, say);
            say.run();
        });
        var rows = HostedSpeech.read(BODY);
        linked(inner[0], rows.get(start).getAsJsonObject());
        linked(outer, rows.get(start + 1).getAsJsonObject());
        check(!inner[0].get("speechRequestId").equals(outer.get("speechRequestId")));

        var root = Path.of("journal");
        var signature = new JsonObject();
        signature.addProperty("tool", "say");
        outer.addProperty("state", "partial");
        try (var journal = new HostedActionReceipts(root)) {
            check(journal.call(BODY, "original-1", signature, () -> CompletableFuture.completedFuture(outer))
                    .get().equals(outer));
        }
        try (var restarted = new HostedActionReceipts(root)) {
            check(restarted.result(BODY, "original-1").get().equals(outer));
            check(restarted.call(BODY, "original-1", signature, () -> CompletableFuture.failedFuture(
                    new AssertionError("Replayed speech"))).get().equals(outer));
        }
        check(HostedSpeech.read(BODY).size() == rows.size());
        System.out.println("Hosted speech: " + checks + " checks passed");
    }
}
