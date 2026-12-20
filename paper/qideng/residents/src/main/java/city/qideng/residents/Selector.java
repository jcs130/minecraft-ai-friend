package city.qideng.residents;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.json.simple.JSONValue;
import org.json.simple.parser.JSONParser;
import static city.qideng.residents.Town.*;

/** Optional OpenAI-compatible chat completions; startup and replay do not require a model. */
final class Selector implements AutoCloseable {
    record Answer(Plan plan, Result result, String candidate, long queueNanos, boolean requested) {}
    private final URI endpoint;
    private final String model;
    private final String key;
    private final HttpClient http;

    Selector(Map<String, String> env) {
        model = env.getOrDefault("QIDENG_QWEN_MODEL", "");
        key = env.getOrDefault("QIDENG_QWEN_KEY", "");
        endpoint = URI.create(env.getOrDefault("QIDENG_QWEN_URL", ""));
        if (!env.isEmpty() && (endpoint.getHost() == null || endpoint.getUserInfo() != null ||
            endpoint.getQuery() != null || model.isBlank() ||
            !("https".equalsIgnoreCase(endpoint.getScheme()) ||
              ("http".equalsIgnoreCase(endpoint.getScheme()) && "127.0.0.1".equals(endpoint.getHost()))))) {
            throw new IllegalArgumentException("invalid model configuration");
        }
        http = env.isEmpty() ? null : HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(2)).followRedirects(HttpClient.Redirect.NEVER).build();
    }

    boolean onlineMode() { return http != null; }
    @Override public void close() { if (http != null) http.shutdownNow(); }

    Answer select(Plan plan) {
        long started = System.nanoTime();
        long queued = started - plan.submitted();
        boolean requested = false;
        try {
            if (plan.fault() == Fault.OFFLINE) throw new IOException("simulated");
            if (plan.fault() == Fault.TIMEOUT) throw new HttpTimeoutException("simulated");
            if (started - plan.deadline() >= 0) return new Answer(plan, Result.EXPIRED, "", queued, false);
            String choice;
            if (plan.fault() == Fault.INVALID) choice = "not_offered";
            else if (http == null || plan.fault() != Fault.NONE) choice = replay(plan.input());
            else {
                requested = true;
                choice = query(plan.input());
            }
            return new Answer(plan, Result.OK, choice, queued, requested);
        } catch (HttpTimeoutException timeout) {
            return new Answer(plan, Result.TIMEOUT, "", queued, requested);
        } catch (InterruptedException stop) {
            Thread.currentThread().interrupt();
            return new Answer(plan, Result.STALE, "", queued, requested);
        } catch (IOException offline) {
            return new Answer(plan, Result.OFFLINE, "", queued, requested);
        } catch (Exception malformed) {
            return new Answer(plan, Result.INVALID, "", queued, requested);
        }
    }

    private String query(Context input) throws Exception {
        var options = new LinkedHashMap<String, String>();
        for (String id : input.candidates()) options.put(id, input.line(id));
        var message = Map.of("name", input.self().name(), "role", input.self().role(),
            "topic", input.topic().name(), "met", input.met(), "night", input.night(),
            "rain", input.rain(), "options", options);
        String data = JSONValue.toJSONString(Map.of("model", model, "temperature", 0,
            "max_tokens", 96, "messages", List.of(
                Map.of("role", "system", "content", "从 options 选择一个键，只输出 JSON 对象，唯一字段 candidate。"),
                Map.of("role", "user", "content", JSONValue.toJSONString(message)))));
        var builder = HttpRequest.newBuilder(endpoint).timeout(Duration.ofSeconds(3))
            .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(data));
        if (!key.isBlank()) builder.header("Authorization", "Bearer " + key);
        var response = http.send(builder.build(),
            HttpResponse.BodyHandlers.limiting(HttpResponse.BodyHandlers.ofString(), 32_768));
        if (response.statusCode() != 200) throw new IOException("model unavailable");
        return parse(response.body());
    }

    static String parse(String body) throws Exception {
        var parser = new JSONParser();
        var payload = (Map<?, ?>) parser.parse(body);
        var first = (Map<?, ?>) ((List<?>) payload.get("choices")).getFirst();
        var message = (Map<?, ?>) first.get("message");
        var answer = (Map<?, ?>) parser.parse((String) message.get("content"));
        if (answer.size() != 1 || !(answer.get("candidate") instanceof String id)) {
            throw new IllegalArgumentException("invalid answer");
        }
        return id;
    }
}
