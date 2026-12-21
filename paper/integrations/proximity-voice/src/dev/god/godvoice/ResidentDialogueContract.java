package dev.god.godvoice;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.UUID;

/** Bounded, loopback-only connection to the shared resident decision and outcome service. */
final class ResidentDialogueContract {
    enum AudioReuse { NONE, SHARED, PRIVATE }
    record Answer(String text, AudioReuse reuseAudio) {}

    record Request(String event, UUID character, UUID body, UUID speaker, String channel, long observedAt,
                   String utterance, String world, String profession, int dayTime, int hostiles,
                   FolkwaysWorksiteFacts worksites) {
        JsonObject json() {
            var row = identity();
            row.addProperty("channel",channel);
            row.addProperty("observedAt",observedAt);
            row.addProperty("utterance",utterance);
            row.addProperty("world",world);
            row.addProperty("profession",profession);
            row.addProperty("gameTime",dayTime);
            row.addProperty("sleeping",false);
            row.addProperty("hostilesNearby",hostiles);
            var facts = worksites.toJson();
            if (!facts.isEmpty()) row.add("worksites",facts);
            return row;
        }
        JsonObject identity() {
            var row = new JsonObject();
            row.addProperty("schemaVersion",1);
            row.addProperty("eventId",event);
            row.addProperty("characterId",character.toString());
            row.addProperty("bodyUuid",body.toString());
            row.addProperty("speakerUuid",speaker.toString());
            return row;
        }
    }

    private final HttpClient http = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(2))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();
    private final URI decide;
    private final URI outcome;
    private final String key;

    ResidentDialogueContract(String address, Path tokenFile) throws IOException {
        decide = FolkwaysDialogueContract.loopback(address,"/v1/resident/decide");
        outcome = decide.resolve("/v1/resident/outcome");
        key = FolkwaysDialogueContract.token(tokenFile);
    }

    Answer decide(Request request) throws IOException, InterruptedException {
        return decide(request, Duration.ofSeconds(12));
    }

    Answer decide(Request request, Duration timeout) throws IOException, InterruptedException {
        var effective = timeout == null || timeout.toMillis() <= 0 ? Duration.ofMillis(1) : timeout;
        var packet = request(decide, request.json(), effective);
        return parse(new String(FolkwaysDialogueContract.exchange(http,packet,4096,"Resident decision"),
                StandardCharsets.UTF_8),request.event());
    }

    static Answer parse(String raw, String event) throws IOException {
        try {
            var payload = JsonParser.parseString(raw).getAsJsonObject();
            var decision = payload.getAsJsonObject("decision");
            var reuse = AudioReuse.NONE;
            if (decision.has("reuseAudio")) {
                if (!"reply".equals(decision.get("kind").getAsString()) || !decision.getAsJsonPrimitive("reuseAudio").isString())
                    throw new IllegalArgumentException("Invalid resident audio reuse");
                reuse = switch (decision.remove("reuseAudio").getAsString()) {
                    case "shared" -> AudioReuse.SHARED;
                    case "private" -> AudioReuse.PRIVATE;
                    default -> throw new IllegalArgumentException("Invalid resident audio reuse");
                };
            }
            return new Answer(FolkwaysDialogueContract.parse(payload.toString(),event),reuse);
        } catch (RuntimeException malformed) {
            throw new IOException("Malformed resident decision",malformed);
        }
    }

    void outcome(JsonObject payload) throws IOException, InterruptedException {
        var response = http.send(request(outcome,payload,Duration.ofSeconds(4)), HttpResponse.BodyHandlers.discarding());
        if (response.statusCode() != 200 && response.statusCode() != 204)
            throw new FolkwaysDialogueContract.HttpFailure("Resident outcome",response.statusCode());
    }

    private HttpRequest request(URI endpoint, JsonObject row, Duration timeout) {
        return HttpRequest.newBuilder(endpoint).timeout(timeout)
                .header("Authorization","Bearer "+key).header("Content-Type","application/json")
                .POST(HttpRequest.BodyPublishers.ofString(row.toString(),StandardCharsets.UTF_8)).build();
    }
}
