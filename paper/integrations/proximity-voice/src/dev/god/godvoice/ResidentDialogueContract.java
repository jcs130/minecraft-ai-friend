package dev.god.godvoice;

import com.google.gson.JsonObject;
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

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2))
            .followRedirects(HttpClient.Redirect.NEVER).build();
    private final URI decide;
    private final URI outcome;
    private final String key;

    ResidentDialogueContract(String address, Path tokenFile) throws IOException {
        decide = FolkwaysDialogueContract.loopback(address,"/v1/resident/decide");
        outcome = decide.resolve("/v1/resident/outcome");
        key = FolkwaysDialogueContract.token(tokenFile);
    }

    String decide(Request request) throws IOException, InterruptedException {
        var packet = request(decide, request.json(), Duration.ofSeconds(12));
        return FolkwaysDialogueContract.parse(new String(FolkwaysDialogueContract.exchange(http,packet,4096,"Resident decision"),
                StandardCharsets.UTF_8),request.event());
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