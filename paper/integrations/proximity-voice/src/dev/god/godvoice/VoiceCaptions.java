package dev.god.godvoice;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.util.Objects;
import java.util.UUID;

/** Subscription capability and evidence for one original microphone segment. No audio is retained here. */
final class VoiceCaptions {
    static final long HEALTH_MAX_AGE_MS = 12_000;
    static final int LEASE_MS = 30_000;

    static boolean recognizerLoaded(String body) {
        try {
            JsonObject health = JsonParser.parseString(body).getAsJsonObject();
            return health.getAsJsonPrimitive("ok").isBoolean() && health.get("ok").getAsBoolean()
                && health.getAsJsonPrimitive("asrLoaded").isBoolean() && health.get("asrLoaded").getAsBoolean();
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    static void subscription(JsonObject row, UUID listener, boolean events, boolean enabled,
                             boolean available, long healthyAt, long now) {
        boolean ready = events && enabled && available && healthyAt > 0
            && healthyAt <= now && now - healthyAt <= HEALTH_MAX_AGE_MS;
        row.addProperty("listenerId", listener.toString());
        row.addProperty("captionMode", events ? "events" : "chat");
        row.addProperty("captionsEnabled", enabled);
        row.addProperty("asrCoverage", "svc_microphone_best_effort");
        row.addProperty("asrReady", ready);
        row.addProperty("asrLeaseMs", ready ? LEASE_MS : 0);
    }

    // Capture times are server wall-clock milliseconds at the first and last accepted audio packets.
    record Segment(UUID utteranceId, UUID speakerId, String speakerKind, UUID worldId, String world,
                   long startedAt, long endedAt) {
        Segment {
            Objects.requireNonNull(utteranceId);
            Objects.requireNonNull(speakerId);
            Objects.requireNonNull(worldId);
            if (!("player".equals(speakerKind) || "npc".equals(speakerKind)) || world == null || world.isBlank()
                || startedAt <= 0 || endedAt < startedAt) throw new IllegalArgumentException("invalid capture");
        }

        boolean current(UUID speaker, UUID origin, long at) {
            return speakerId.equals(speaker) && worldId.equals(origin)
                && at >= endedAt && at - startedAt <= 120_000;
        }

        void attach(JsonObject row, UUID listener, long receivedAt) {
            row.addProperty("asrSource", "svc_microphone");
            row.addProperty("utteranceId", utteranceId.toString());
            row.addProperty("listenerId", listener.toString());
            row.addProperty("speakerKind", speakerKind);
            row.addProperty("deliveryScope", "nearby");
            row.addProperty("world", world);
            row.addProperty("worldId", worldId.toString());
            row.addProperty("occurredAt", startedAt);
            row.addProperty("captureStartedAt", startedAt);
            row.addProperty("captureEndedAt", endedAt);
            row.addProperty("receivedAt", receivedAt);
            row.addProperty("trusted", false);
        }

        JsonObject caption(UUID listener, String speaker, String text, long now) {
            JsonObject row = new JsonObject();
            row.addProperty("type", "nearby_voice");
            row.addProperty("speaker", speaker);
            row.addProperty("speakerUuid", speakerId.toString());
            row.addProperty("text", text);
            row.addProperty("channel", "voice");
            row.addProperty("selfCaption", listener.equals(speakerId));
            attach(row, listener, now);
            return row;
        }
    }
}
