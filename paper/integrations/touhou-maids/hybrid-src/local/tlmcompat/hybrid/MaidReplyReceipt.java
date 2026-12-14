package local.tlmcompat.hybrid;

import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Set;
import java.util.UUID;
import local.tlmcompat.qiandengji.ReceiptJournal;

/** An operation's own speech receipt. The active playback may belong to another turn. */
final class MaidReplyReceipt {
    private static final Set<String> STATES = Set.of("queued", "preparing", "playing", "sent",
            "skipped", "failed", "cancelled");

    static String requestId(String operation) {
        return "r_" + UUID.nameUUIDFromBytes(operation.getBytes(StandardCharsets.UTF_8));
    }

    private static boolean matches(JsonObject row, String key, String expected) {
        return new JsonPrimitive(expected).equals(row.get(key));
    }

    static JsonObject read(ReceiptJournal receipts, UUID maid, UUID owner, String operation,
                           String spoken, JsonObject profile) {
        var out = new JsonObject();
        out.addProperty("speakerUuid", maid.toString());
        out.addProperty("operationId", operation);
        out.addProperty("intent", "reply");
        out.addProperty("hearingVerified", false);
        out.addProperty("retryAllowed", false);
        // Copy capabilities only. Never inherit requestId, state or reason from the queue head.
        for (String key : Set.of("voice", "voiceGainDb", "transport", "partnerRangeBlocks", "visitorRangeBlocks"))
            if (profile.has(key)) out.add(key, profile.get(key));
        boolean enabled = receipts != null && owner != null && profile.has("voice")
                && new JsonPrimitive(true).equals(profile.get("enabled"));
        out.addProperty("enabled", enabled);
        if (!enabled) {
            out.addProperty("state", "unavailable");
            out.addProperty("reason", "reply_voice_unavailable");
            return out;
        }
        out.addProperty("state", "unknown");
        out.addProperty("reason", "speech_receipt_unavailable_no_replay");
        String request = requestId(operation);
        try {
            var row = receipts.read(maid, request);
            if (row == null) return out;
            // ReceiptJournal hashes action + LF + the original reservation arguments.
            String voice = profile.get("voice").getAsString();
            String canonical = "speech\n" + voice + "\nreply\n" + MaidShortReply.text(spoken);
            String fingerprint = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(canonical.getBytes(StandardCharsets.UTF_8)));
            if (!matches(row, "maidId", maid.toString()) || !matches(row, "actorId", owner.toString())
                    || !matches(row, "operationId", request) || !matches(row, "action", "speech")
                    || !matches(row, "fingerprint", fingerprint)) return out;
            var evidence = row.getAsJsonObject("observation");
            if (evidence == null || !matches(evidence, "kind", "reply") || !matches(evidence, "voice", voice)
                    || evidence.has("speakerUuid") && !matches(evidence, "speakerUuid", maid.toString())) return out;
            String state = row.get("status").getAsString();
            if (!STATES.contains(state)) return out;
            String reason = evidence.get("reason").getAsString();
            var offers = evidence.getAsJsonPrimitive("packetOffers");
            if (!offers.isNumber()) return out;
            int count = offers.getAsBigDecimal().intValueExact();
            if (count < 0 || state.equals("sent") && count == 0) return out;
            out.addProperty("state", state);
            out.addProperty("reason", reason);
            out.addProperty("requestId", request);
            out.addProperty("speechRequestId", request);
            out.addProperty("packetOffers", count);
        } catch (Exception malformedOrMissing) {
            // A failed read is not permission to enqueue a second voice.
        }
        return out;
    }
}
