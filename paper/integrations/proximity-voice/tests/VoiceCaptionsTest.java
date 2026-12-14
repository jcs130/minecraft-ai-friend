package dev.god.godvoice;

import com.google.gson.JsonObject;
import java.util.Set;
import java.util.UUID;

/** Synthetic times and identities only. No SVC, audio, server or model. */
public final class VoiceCaptionsTest {
    private static int checks;
    private static final UUID SOURCE = UUID.randomUUID(), LISTENER = UUID.randomUUID(), WORLD = UUID.randomUUID();
    private static final UUID MIC = UUID.randomUUID(), SUB = UUID.randomUUID();

    static void check(boolean ok) {
        if (!ok) throw new AssertionError("caption check " + (checks + 1));
        checks++;
    }

    private static JsonObject ack(boolean events, boolean enabled, boolean available, long healthyAt) {
        JsonObject row = new JsonObject();
        row.addProperty("requestId", SUB.toString());
        row.addProperty("state", "subscribed");
        row.addProperty("actualHearingVerified", false);
        VoiceCaptions.subscription(row, LISTENER, events, enabled, available, healthyAt, 50_000);
        check(row.get("requestId").getAsString().equals(SUB.toString())
            && row.get("listenerId").getAsString().equals(LISTENER.toString())
            && row.get("state").getAsString().equals("subscribed") && !row.get("actualHearingVerified").getAsBoolean());
        check(row.get("captionMode").getAsString().equals(events ? "events" : "chat")
            && row.get("captionsEnabled").getAsBoolean() == enabled);
        check(row.get("asrCoverage").getAsString().equals("svc_microphone_best_effort"));
        check(row.get("asrLeaseMs").getAsInt() == (row.get("asrReady").getAsBoolean() ? 30_000 : 0));
        return row;
    }

    public static void main(String[] args) {
        check(VoiceCaptions.recognizerLoaded("{\"ok\":true,\"asrLoaded\":true}"));
        for (String bad : new String[]{"", "{}", "[]", "no", "{\"ok\":false,\"asrLoaded\":true}",
                "{\"ok\":true,\"asrLoaded\":false}", "{\"ok\":true,\"asrLoaded\":\"true\"}"})
            check(!VoiceCaptions.recognizerLoaded(bad));
        for (int flags = 0; flags < 8; flags++)
            check(ack((flags & 1)!=0, (flags & 2)!=0, (flags & 4)!=0, 49_900)
                .get("asrReady").getAsBoolean() == (flags == 7));
        for (long time : new long[]{0, 37_999, 50_001})
            check(!ack(true, true, true, time).get("asrReady").getAsBoolean());
        check(ack(true,true,true,38_000).get("asrReady").getAsBoolean());

        var segment = new VoiceCaptions.Segment(MIC, SOURCE, "player", WORLD, "minecraft:aincrad", 1000, 1400);
        check(!segment.current(LISTENER, WORLD, 1500));
        check(!segment.current(SOURCE, UUID.randomUUID(), 1500));
        check(!segment.current(SOURCE, WORLD, 1399));
        check(segment.current(SOURCE, WORLD, 121000));
        check(!segment.current(SOURCE, WORLD, 121001));
        JsonObject player = segment.caption(LISTENER, "Test", "hello", 1560);
        check(player.get("speakerUuid").getAsString().equals(SOURCE.toString()));
        check(player.get("type").getAsString().equals("nearby_voice") && player.get("channel").getAsString().equals("voice"));
        check(!player.get("selfCaption").getAsBoolean());
        check(segment.caption(SOURCE, "Test", "hello", 1560).get("selfCaption").getAsBoolean());
        check(!player.get("trusted").getAsBoolean() && player.get("world").getAsString().equals("minecraft:aincrad"));
        check(player.get("worldId").getAsString().equals(WORLD.toString()));
        check(player.get("captureStartedAt").getAsLong()==1000 && player.get("occurredAt").getAsLong()==1000);
        check(player.get("captureEndedAt").getAsLong()==1400 && player.get("receivedAt").getAsLong()==1560);
        check(player.get("asrSource").getAsString().equals("svc_microphone"));
        JsonObject nativeEvent = new JsonObject(), social = new JsonObject();
        String id = "qdvoice:" + SOURCE + ":voice_" + MIC;
        nativeEvent.addProperty("eventId", id);
        UUID maid = UUID.randomUUID(), numen = UUID.randomUUID(), request = UUID.randomUUID();
        social.addProperty("id", request.toString());
        social.addProperty("channel", "nearby");
        social.addProperty("medium", "voice");
        segment.attach(nativeEvent, maid, 1600);
        segment.attach(social, numen, 1620);
        check(nativeEvent.get("eventId").getAsString().equals(id));
        check(social.get("id").getAsString().equals(request.toString()) && social.get("channel").getAsString().equals("nearby"));
        check(Set.of(player.get("listenerId"),nativeEvent.get("listenerId"),social.get("listenerId")).size()==3);
        for (var row : new JsonObject[]{player,nativeEvent,social}) {
            check(row.get("utteranceId").getAsString().equals(MIC.toString()));
            check(!row.has("audio") && !row.has("token") && !row.has("session"));
        }
        System.out.println("Caption readiness and original segment: " + checks + " checks passed");
    }
}
