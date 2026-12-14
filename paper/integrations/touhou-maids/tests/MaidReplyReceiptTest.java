package local.tlmcompat.hybrid;

import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;
import local.tlmcompat.qiandengji.ReceiptJournal;

/** Synthetic identities, real on-disk voice and native-body journals, no server or TTS. */
public final class MaidReplyReceiptTest {
    private static final UUID OWNER = UUID.randomUUID(), A = UUID.randomUUID(), B = UUID.randomUUID();
    private static final String OP = "turn-12078", TEXT = "先在这里等。", VOICE = "fixture";
    private static final String REQUEST = "r_" + UUID.nameUUIDFromBytes(OP.getBytes(StandardCharsets.UTF_8));
    private static int checks;

    private static void check(boolean ok, String name) {
        if (!ok) throw new AssertionError(name);
        checks++;
    }

    private static JsonObject evidence(UUID id, String reason, int packets) {
        var row = new JsonObject();
        row.addProperty("voice", VOICE);
        row.addProperty("kind", "reply");
        row.addProperty("reason", reason);
        row.addProperty("speakerUuid", id.toString());
        row.addProperty("packetOffers", packets);
        row.addProperty("listenerUuids", "private");
        return row;
    }

    private static void unverified(JsonObject row, String reason) {
        check(!row.has("requestId") && !row.has("speechRequestId") && !row.has("packetOffers")
                && !row.get("hearingVerified").getAsBoolean() && !row.get("retryAllowed").getAsBoolean()
                && !"sent".equals(row.get("state").getAsString()), reason);
    }

    public static void main(String[] args) throws Exception {
        var dir = Path.of(args[0]);
        var journal = new ReceiptJournal(dir.resolve("speech"));
        var profile = new JsonObject();
        profile.addProperty("voice", VOICE);
        profile.addProperty("enabled", true);
        profile.addProperty("requestId", MaidReplyReceipt.requestId("turn-12077"));
        profile.addProperty("state", "playing");
        profile.addProperty("reason", "older");
        profile.addProperty("packetOffers", 51);
        profile.addProperty("hearingVerified", true);
        profile.addProperty("displayName", "同名");
        var original = profile.deepCopy();
        String input = VOICE + "\nreply\n" + TEXT;
        check(REQUEST.equals(MaidReplyReceipt.requestId(OP)), "UTF-8 name UUID remains compatible");
        unverified(MaidReplyReceipt.read(journal, A, OWNER, OP, TEXT, profile), "missing row");
        check(journal.read(A, REQUEST) == null, "lookup never reserves a new operation");
        unverified(MaidReplyReceipt.read(null, A, OWNER, OP, TEXT, profile), "disabled service");
        check(journal.reserve(A, OWNER, REQUEST, "speech", input) == null, "first speech reservation");
        unverified(MaidReplyReceipt.read(journal, A, OWNER, OP, TEXT, profile), "reservation alone proves no send");
        journal.finish(A, REQUEST, "queued", evidence(A, "previous_reply_playing", 0));
        var queued = MaidReplyReceipt.read(journal, A, OWNER, OP, TEXT, profile);
        check(queued.get("state").getAsString().equals("queued")
                && queued.get("reason").getAsString().equals("previous_reply_playing")
                && queued.get("packetOffers").getAsInt() == 0, "waiting reply cannot inherit the active turn");
        check(queued.get("operationId").getAsString().equals(OP) && queued.get("requestId").getAsString().equals(REQUEST)
                && queued.get("speechRequestId").getAsString().equals(REQUEST)
                && queued.get("speakerUuid").getAsString().equals(A.toString()), "both IDs and the real body");
        check(!queued.get("hearingVerified").getAsBoolean() && !queued.get("retryAllowed").getAsBoolean()
                && !queued.has("listenerUuids") && !queued.has("displayName"), "no recipient or nickname leak");
        check(original.equals(profile), "playback state unchanged");
        unverified(MaidReplyReceipt.read(journal, B, OWNER, OP, TEXT, profile), "same name, different body");
        unverified(MaidReplyReceipt.read(journal, A, B, OP, TEXT, profile), "wrong owner");
        unverified(MaidReplyReceipt.read(journal, A, OWNER, OP, "另一句话。", profile), "same ID different words");
        unverified(MaidReplyReceipt.read(journal, A, OWNER, "turn-12079", TEXT, profile), "different operation");
        var disabled = profile.deepCopy();
        disabled.addProperty("enabled", false);
        unverified(MaidReplyReceipt.read(journal, A, OWNER, OP, TEXT, disabled), "muted");
        journal.reserve(B, OWNER, REQUEST, "speech", input);
        journal.finish(B, REQUEST, "skipped", evidence(B, "no_connected_voice_listener", 0));
        var skipped = MaidReplyReceipt.read(journal, B, OWNER, OP, TEXT, profile);
        check(skipped.get("speakerUuid").getAsString().equals(B.toString())
                && skipped.get("state").getAsString().equals("skipped")
                && skipped.get("reason").getAsString().equals("no_connected_voice_listener"), "separate body can skip");
        check(queued.equals(MaidReplyReceipt.read(journal, A, OWNER, OP, TEXT, profile)), "A still queued");
        journal.finish(A, REQUEST, "sent", evidence(B, "", 3));
        unverified(MaidReplyReceipt.read(journal, A, OWNER, OP, TEXT, profile), "wrong speaker in evidence");
        journal.finish(A, REQUEST, "sent", evidence(A, "no_packet_receiver", 0));
        unverified(MaidReplyReceipt.read(journal, A, OWNER, OP, TEXT, profile), "zero packet offers");
        var legacy = evidence(A, "hearing_unverified", 8);
        legacy.remove("speakerUuid");
        journal.finish(A, REQUEST, "sent", legacy);
        var reopened = new ReceiptJournal(dir.resolve("speech"));
        var sent = MaidReplyReceipt.read(reopened, A, OWNER, OP, TEXT, profile);
        check(sent.get("state").getAsString().equals("sent") && !sent.get("hearingVerified").getAsBoolean()
                && sent.get("packetOffers").getAsInt() == 8, "legacy row bound by UUID and fingerprint after restart");
        check(reopened.reserve(A, OWNER, REQUEST, "speech", input) != null, "journal forbids repeat dispatch");
        var control = new MaidBodyControl(dir.resolve("body"), Map.of(A, OWNER));
        var command = new JsonObject();
        command.addProperty("requestId", OP);
        command.addProperty("action", "speak");
        command.addProperty("text", TEXT);
        check(control.reserve(OWNER, A, OP, command) == null, "first body dispatch");
        var observation = new JsonObject();
        observation.add("voice", queued);
        control.finish(A, OP, "applied", observation);
        var restarted = new MaidBodyControl(dir.resolve("body"), Map.of(A, OWNER));
        var retry = restarted.reserve(OWNER, A, OP, command);
        check(retry.getAsJsonObject("observation").getAsJsonObject("voice").equals(queued),
                "original body receipt is stable, not a second dispatch or the current queue head");
        command.addProperty("text", "不同。");
        try {
            restarted.reserve(OWNER, A, OP, command);
            throw new AssertionError("expected body conflict");
        } catch (MaidBodyControl.Fault fault) {
            check(fault.code.equals("REQUEST_CONFLICT"), "changed request rejected before replay");
        }
        System.out.println("PASS " + checks + " operation-scoped speech receipt checks");
    }
}
