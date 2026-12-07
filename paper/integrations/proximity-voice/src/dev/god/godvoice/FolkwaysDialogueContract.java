package dev.god.godvoice;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

final class FolkwaysDialogueContract {

    static final long TURN_MS = 24_000;
    private static final int MAX_REPLY = 140;
    private final HttpClient http = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(2)).followRedirects(HttpClient.Redirect.NEVER).build();
    private final URI endpoint;
    private final String key;

    record Turn(String eventId, String residentId, UUID body, UUID speaker, String name, String profession,
                String world, long observedAt, int dayTime, int hostiles, String persona, String utterance, String channel,
                FolkwaysWorksiteFacts worksites) {
        Turn(String eventId, String residentId, UUID body, UUID speaker, String name, String profession,
             String world, long observedAt, int dayTime, int hostiles, String persona, String utterance, String channel) {
            this(eventId, residentId, body, speaker, name, profession, world, observedAt, dayTime, hostiles,
                    persona, utterance, channel, FolkwaysWorksiteFacts.EMPTY);
        }
    }

    record Remembered(String input, String reply) {}

    static final class HttpFailure extends IOException {
        private final int status;

        HttpFailure(String lane, int status) {
            super(lane + " unavailable (HTTP " + status + ")");
            this.status = status;
        }

        int status() { return status; }
    }

    FolkwaysDialogueContract(String address, Path tokenFile) throws IOException {
        endpoint = loopback(address, "/v1/villager/decide");
        key = token(tokenFile);
    }

    static URI loopback(String address, String path) {
        URI uri = URI.create(address);
        if (!"http".equals(uri.getScheme()) || !"127.0.0.1".equals(uri.getHost()) ||
            uri.getPort() <= 0 || uri.getPort() > 65535 || !path.equals(uri.getRawPath()) ||
            uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null) {
            throw new IllegalArgumentException("Expected a numeric loopback service with the documented path");
        }
        return uri;
    }

    static String token(Path file) throws IOException {
        if (!file.isAbsolute() || Files.size(file) > 1024) {
            throw new IOException("Expected an absolute path to a readable token file");
        }
        String value = Files.readString(file, StandardCharsets.UTF_8).strip();
        if (!value.matches("[A-Za-z0-9._~-]{32,512}")) throw new IOException("Invalid token file format");
        return value;
    }

    String decide(Turn turn, List<Remembered> recent) throws IOException, InterruptedException {
        HttpRequest request = HttpRequest.newBuilder(endpoint)
            .timeout(Duration.ofSeconds(14))
            .header("Authorization", "Bearer " + key)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(observe(turn, recent).toString(), StandardCharsets.UTF_8))
            .build();
        return parse(new String(exchange(http, request, 4096, "Decision"), StandardCharsets.UTF_8), turn.eventId());
    }

    static byte[] exchange(HttpClient http, HttpRequest request, int limit, String lane)
            throws IOException, InterruptedException {
        var future = http.sendAsync(request, info -> {
            long size = info.headers().firstValueAsLong("Content-Length").orElse(-1);
            return info.statusCode() == 200 && size >= 1 && size <= limit
                ? HttpResponse.BodySubscribers.ofByteArray()
                : HttpResponse.BodySubscribers.replacing(new byte[0]);
        });
        try {
            var response = future.get(request.timeout().orElseThrow().toMillis(), TimeUnit.MILLISECONDS);
            if (response.statusCode() != 200) {
                throw new HttpFailure(lane, response.statusCode());
            }
            byte[] body = response.body();
            if (body.length == 0 || body.length > limit) throw new IOException(lane + " has invalid response size");
            return body;
        } catch (TimeoutException timeout) {
            future.cancel(true);
            throw new HttpTimeoutException(lane + " deadline elapsed");
        } catch (InterruptedException interrupted) {
            future.cancel(true);
            throw interrupted;
        } catch (ExecutionException transport) {
            if (transport.getCause() instanceof HttpTimeoutException timeout) throw timeout;
            throw new IOException(lane + " transport failed", transport.getCause());
        }
    }

    static JsonObject observe(Turn turn, List<Remembered> recent) {
        JsonObject root = new JsonObject();
        root.addProperty("schemaVersion", 1);
        root.addProperty("residentId", turn.residentId());
        root.addProperty("bodyUuid", turn.body().toString());
        root.addProperty("eventId", turn.eventId());
        root.addProperty("speakerUuid", turn.speaker().toString());
        root.addProperty("channel", turn.channel());
        root.addProperty("persona", turn.persona());
        root.addProperty("utterance", turn.utterance());
        JsonObject scene = new JsonObject();
        scene.addProperty("name", turn.name());
        scene.addProperty("profession", turn.profession());
        scene.addProperty("world", turn.world());
        scene.addProperty("observedAt", turn.observedAt());
        scene.addProperty("gameTime", turn.dayTime());
        scene.addProperty("sleeping", false);
        scene.addProperty("hostilesNearby", turn.hostiles());
        scene.add("openCommissions", new JsonArray());
        JsonObject worksiteFacts = turn.worksites().toJson();
        if (worksiteFacts.size() != 0) scene.add("worksites", worksiteFacts);
        root.add("scene", scene);
        JsonArray memory = new JsonArray();
        for (Remembered line : recent) {
            JsonObject row = new JsonObject();
            row.addProperty("player", line.input());
            row.addProperty("villager", line.reply());
            memory.add(row);
        }
        root.add("conciseMemory", memory);
        return root;
    }

    static String parse(String raw, String event) throws IOException {
        try {
            JsonObject root = JsonParser.parseString(raw).getAsJsonObject();
            if (!root.keySet().equals(Set.of("schemaVersion", "eventId", "decision")) ||
                !root.getAsJsonPrimitive("schemaVersion").isNumber() ||
                !root.getAsJsonPrimitive("schemaVersion").getAsString().equals("1") ||
                !root.getAsJsonPrimitive("eventId").isString() ||
                !event.equals(root.get("eventId").getAsString())) {
                throw new IllegalArgumentException("Mismatched decision");
            }
            JsonObject decision = root.getAsJsonObject("decision");
            String kind = decision.get("kind").getAsString();
            if ("continue".equals(kind) && decision.keySet().equals(Set.of("kind"))) return "";
            if ("reply".equals(kind) && decision.keySet().equals(Set.of("kind", "text")) &&
                decision.getAsJsonPrimitive("text").isString()) {
                return checkedText(decision.get("text").getAsString(), MAX_REPLY);
            }
        } catch (RuntimeException error) {
            throw new IOException("Malformed or mismatched decision", error);
        }
        throw new IOException("Unsupported decision");
    }

    static String checkedText(String value, int max) {
        String line = value.strip();
        if (line.isEmpty() || line.length() > max || line.startsWith("/") ||
            line.indexOf('§') >= 0 || line.codePoints().anyMatch(Character::isISOControl)) {
            throw new IllegalArgumentException("Invalid dialogue text");
        }
        return line;
    }

    static boolean fresh(long observedAt, long now) {
        long age = now - observedAt;
        return age >= 0 && age < TURN_MS;
    }
}
