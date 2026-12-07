package dev.god.godvoice;

import com.google.gson.JsonParser;
import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

final class FolkwaysDialogueContract {

    static final long TURN_MS = 24_000;
    private static final int MAX_REPLY = 140;
    private FolkwaysDialogueContract() {}

    static final class HttpFailure extends IOException {
        private final int status;

        HttpFailure(String lane, int status) {
            super(lane + " unavailable (HTTP " + status + ")");
            this.status = status;
        }

        int status() { return status; }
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
