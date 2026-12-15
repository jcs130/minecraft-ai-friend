package city.qideng.residents;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.simple.JSONValue;
import static city.qideng.residents.Town.*;

/** JDK-only loopback transport plus the JSON parser supplied in the pinned Paper bundle. */
public final class SelectorCheck {
    private static final UUID BODY = UUID.randomUUID(), WORLD = UUID.randomUUID(), PEER = UUID.randomUUID();

    static Plan plan() {
        long now = System.nanoTime();
        return new Plan(new Context(PEOPLE.getFirst(), Topic.HELLO, false, false, false),
            BODY, WORLD, PEER, 123, now, now + TimeUnit.SECONDS.toNanos(4), Fault.NONE, 10);
    }

    static void check(boolean ok) {
        if (!ok) throw new AssertionError();
    }

    public static void main(String[] args) throws Exception {
        check(PEOPLE.size() == 12 && PEOPLE.stream().map(Profile::id).distinct().count() == 12);
        Memory first = new Memory(), second = new Memory();
        first.remember(PEER);
        check(first.knows(PEER) && !second.knows(PEER) && !first.knows(BODY));
        for (int i = 0; i < 32; i++) first.remember(new UUID(0, i));
        check(!first.knows(PEER));
        var base = plan();
        check(base.check(base.deadline(), 123, "hello") == Result.EXPIRED);
        check(base.check(base.submitted(), 124, "hello") == Result.STALE);
        check(base.check(base.submitted(), 123, "again") == Result.INVALID);
        check(Trial.percentile(List.of(3d, 2d, 1d, 4d), .5) == 2.5);
        check(Trial.percentile(List.of(3d, 2d, 1d, 4d), .95) == 4);
        try (var replay = new Selector(Map.of())) {
            var result = replay.select(base);
            check(!result.requested() && result.candidate().equals("hello"));
        }
        System.out.println("P2 PASS bounded peer memory, lease, expiration, scope, replay, statistics");

        var seen = new AtomicReference<String>();
        var calls = new AtomicInteger();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/chat", request -> {
            try (request) {
                seen.set(new String(request.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                int requestNo = calls.incrementAndGet();
                String answer = switch (requestNo) {
                    case 1 -> JSONValue.toJSONString(Map.of("candidate", "hello"));
                    case 2 -> JSONValue.toJSONString(Map.of("candidate", "forbidden"));
                    case 3 -> JSONValue.toJSONString(Map.of("candidate", "hello", "action", "unexpected"));
                    default -> "";
                };
                if (requestNo == 4) {
                    try { Thread.sleep(3300); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                }
                var bytes = JSONValue.toJSONString(Map.of("choices", List.of(
                    Map.of("message", Map.of("content", answer))))).getBytes(StandardCharsets.UTF_8);
                request.sendResponseHeaders(200, bytes.length);
                request.getResponseBody().write(bytes);
            }
        });
        server.start();
        var config = Map.of("QIDENG_QWEN_URL", "http://127.0.0.1:" + server.getAddress().getPort() + "/chat",
            "QIDENG_QWEN_MODEL", "synthetic");
        try (var selector = new Selector(config)) {
            try {
                var reply = selector.select(plan());
                check(reply.requested() && reply.result() == Result.OK && reply.candidate().equals("hello"));
                var payload = seen.get();
                check(payload.contains("木槿") && !payload.contains("闻潮") && !payload.contains(BODY.toString())
                    && !payload.contains(WORLD.toString()) && !payload.contains(PEER.toString()));
                var invented = selector.select(plan());
                check(invented.plan().check(System.nanoTime(), 123, invented.candidate()) == Result.INVALID);
                check(selector.select(plan()).result() == Result.INVALID);
                check(selector.select(plan()).result() == Result.TIMEOUT);
                check(calls.get() == 4);
            } finally {
                server.stop(0);
            }
            check(selector.select(plan()).result() == Result.OFFLINE);
        }
        System.out.println("P2 PASS local HTTP stub, prompt boundaries, invalid choice/field, timeout, disconnect");
    }
}
