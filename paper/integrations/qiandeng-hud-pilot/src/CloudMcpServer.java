package org.qiandengji.hudpilot;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Streamable HTTP JSON-RPC 2.0 bridge for Cloud City companion & hub MCP tools.
 * Uses zero-disk SHA-256 Bearer tokens, Origin header blocking, IP rate limiting,
 * and strict human-in-the-loop confirmation before mutating companion strategy.
 */
public final class CloudMcpServer implements AutoCloseable {
    @FunctionalInterface
    public interface MainThreadRunner {
        <T> T callSync(Callable<T> task) throws Exception;
    }

    @FunctionalInterface
    public interface PlayerNotifier {
        void notifyProposal(UUID playerUuid, String summary);
    }

    public enum ProposalConfirmStatus {
        CONFIRMED,
        NO_PENDING,
        EXPIRED,
        REVISION_CONFLICT
    }

    public record PendingProposal(
            UUID owner,
            String strategy,
            int expectedRevision,
            int healThreshold,
            int openerDelayTicks,
            String tacticsJson,
            long expiresAtMs
    ) {}

    private static final Gson JSON = new Gson();
    private static final int MAX_BODY_BYTES = 8192;
    private static final long RATE_WINDOW_MS = 10_000L;
    private static final int RATE_LIMIT_MAX = 40;
    private static final long PROPOSAL_TTL_MS = 5L * 60L * 1000L;
    private static final Set<String> VALID_STRATEGIES = Set.of(
            "GUARD_COUNTER", "AGGRESSIVE_CHASE", "KITE_RANGED", "FLANK_BURST"
    );

    private static final Map<String, Object> EMPTY_SCHEMA = Map.of(
            "type", "object", "properties", Map.of(), "additionalProperties", false);
    private static final Map<String, Object> SCOUT_SCHEMA = Map.of(
            "type", "object",
            "additionalProperties", false,
            "properties", Map.of(
                    "archetype", Map.of("type", "string", "enum",
                            List.of("heavy_greatsword", "iron_counter", "star_kite", "shadow_flank"))
            ));
    private static final Map<String, Object> PROPOSE_SCHEMA = Map.of(
            "type", "object",
            "additionalProperties", false,
            "required", List.of("strategy", "expectedRevision"),
            "properties", Map.of(
                    "strategy", Map.of("type", "string", "enum",
                            List.of("GUARD_COUNTER", "AGGRESSIVE_CHASE", "KITE_RANGED", "FLANK_BURST")),
                    "expectedRevision", Map.of("type", "integer", "minimum", 1),
                    "healThreshold", Map.of("type", "integer", "minimum", 10, "maximum", 80),
                    "openerDelayTicks", Map.of("type", "integer", "minimum", 0, "maximum", 60)
            ));
    private static final Map<String, Object> SHARE_SCHEMA = Map.of(
            "type", "object",
            "additionalProperties", false,
            "required", List.of("action"),
            "properties", Map.of(
                    "action", Map.of("type", "string", "enum", List.of("create", "inspect")),
                    "code", Map.of("type", "string"),
                    "weaponId", Map.of("type", "string"),
                    "runeId", Map.of("type", "string")
            ));

    private static final List<Map<String, Object>> TOOLS = List.of(
            tool("hub_status", "Read Cloud City player profile, energy, currencies, 3-choose-2 commissions, and inbox count.", EMPTY_SCHEMA),
            tool("maid_status", "Read paired companion bond level, Elo, active strategy, current revision, and pending proposal.", EMPTY_SCHEMA),
            tool("maid_loadout_read", "Read companion skin, tactics modifiers, loadout metadata, and available content catalog summary.", EMPTY_SCHEMA),
            tool("maid_scout_opponent", "Inspect the 4 resident arena guardian styles and counterplay recommendations.", SCOUT_SCHEMA),
            tool("maid_latest_replay", "Read unseen defender match alerts and latest arena replay summary.", EMPTY_SCHEMA),
            tool("maid_propose_strategy", "Stage a strategy change proposal with expectedRevision optimistic locking. Requires in-game player confirmation.", PROPOSE_SCHEMA),
            tool("strategy_share_code", "Create or inspect a 10-character Cloud City strategy & loadout share code (QD-XXXX-XXXX).", SHARE_SCHEMA)
    );

    private static final List<Map<String, Object>> GUARDIANS = List.of(
            Map.of("archetype", "heavy_greatsword", "name", "重剑猛攻傀儡", "strategy", "AGGRESSIVE_CHASE",
                    "weapon", "t3_greatsword", "armor", "t3_bulwark",
                    "hint", "开局全速压进，推荐 GUARD_COUNTER + 磐石初幕/反震荆棘反制"),
            Map.of("archetype", "iron_counter", "name", "盾反铁壁傀儡", "strategy", "GUARD_COUNTER",
                    "weapon", "t3_spear", "armor", "t3_bulwark",
                    "hint", "擅长反震与持久耗血，推荐 KITE_RANGED + 破甲星印拆甲"),
            Map.of("archetype", "star_kite", "name", "星法风筝傀儡", "strategy", "KITE_RANGED",
                    "weapon", "t3_staff", "armor", "t3_starweave",
                    "hint", "维持 5-9 格远程拉扯，推荐 FLANK_BURST + 霜息之印近身留人"),
            Map.of("archetype", "shadow_flank", "name", "暗影背刺傀儡", "strategy", "FLANK_BURST",
                    "weapon", "t3_crossbow", "armor", "t3_gale",
                    "hint", "斜向绕侧打爆发，推荐 GUARD_COUNTER 或磐石初幕防先手")
    );

    private final HubStore store;
    private final ContentRegistry registry;
    private final SafeDeliveryService.PairingAuthManager authManager;
    private final MainThreadRunner mainRunner;
    private final PlayerNotifier notifier;
    private final String bindHost;
    private final String publicUrl;
    private final String serverVersion;
    private final HttpServer server;
    private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();
    private final Map<UUID, PendingProposal> pendingProposals = new ConcurrentHashMap<>();
    private final Map<String, Deque<Long>> rateBuckets = new ConcurrentHashMap<>();

    public CloudMcpServer(
            HubStore store,
            ContentRegistry registry,
            SafeDeliveryService.PairingAuthManager authManager,
            MainThreadRunner mainRunner,
            PlayerNotifier notifier,
            String bindHost,
            int port,
            String publicUrl,
            String serverVersion
    ) throws IOException {
        this.store = store;
        this.registry = registry;
        this.authManager = authManager;
        this.mainRunner = mainRunner;
        this.notifier = notifier;
        this.bindHost = (bindHost != null && !bindHost.isBlank()) ? bindHost : "127.0.0.1";
        this.publicUrl = publicUrl != null ? publicUrl : "";
        this.serverVersion = serverVersion != null ? serverVersion : "0.8.0";

        this.server = HttpServer.create(new InetSocketAddress(this.bindHost, port), 16);
        this.server.createContext("/health", this::handleHealth);
        this.server.createContext("/mcp/pair", this::handlePair);
        this.server.createContext("/mcp", this::handleMcp);
        this.server.setExecutor(workers);
        this.server.start();
    }

    public int getBoundPort() {
        return server.getAddress().getPort();
    }

    public String getEffectiveMcpUrl() {
        if (!publicUrl.isBlank()) return publicUrl;
        return "http://" + bindHost + ":" + getBoundPort() + "/mcp";
    }

    public PendingProposal getPendingProposal(UUID owner) {
        PendingProposal p = pendingProposals.get(owner);
        if (p == null) return null;
        if (System.currentTimeMillis() > p.expiresAtMs()) {
            pendingProposals.remove(owner, p);
            return null;
        }
        return p;
    }

    public ProposalConfirmStatus confirmPendingProposal(UUID owner) {
        PendingProposal prop = pendingProposals.get(owner);
        if (prop == null) return ProposalConfirmStatus.NO_PENDING;
        if (System.currentTimeMillis() > prop.expiresAtMs()) {
            pendingProposals.remove(owner, prop);
            return ProposalConfirmStatus.EXPIRED;
        }
        boolean applied = store.updateCompanionStrategyOptimistic(
                owner, prop.expectedRevision(), prop.strategy(), prop.tacticsJson());
        pendingProposals.remove(owner, prop);
        return applied ? ProposalConfirmStatus.CONFIRMED : ProposalConfirmStatus.REVISION_CONFLICT;
    }

    @Override
    public void close() {
        server.stop(0);
        workers.shutdownNow();
    }

    // ==================== HTTP Handlers ====================

    private void handleHealth(HttpExchange ex) throws IOException {
        try (ex) {
            if (rejectOriginOrRateLimit(ex)) return;
            if (!"GET".equalsIgnoreCase(ex.getRequestMethod())) {
                sendJson(ex, 405, Map.of("ok", false, "error", "method_not_allowed"));
                return;
            }
            sendJson(ex, 200, Map.of("ok", true, "service", "qiandeng-mcp", "version", serverVersion));
        }
    }

    private void handlePair(HttpExchange ex) throws IOException {
        try (ex) {
            if (rejectOriginOrRateLimit(ex)) return;
            if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
                sendJson(ex, 405, Map.of("ok", false, "error", "method_not_allowed"));
                return;
            }
            byte[] raw = readLimitedBody(ex);
            if (raw == null) return;
            JsonObject req;
            try {
                req = JsonParser.parseString(new String(raw, StandardCharsets.UTF_8)).getAsJsonObject();
            } catch (RuntimeException badJson) {
                sendJson(ex, 400, Map.of("ok", false, "error", "invalid_json"));
                return;
            }
            String code = req.has("code") && req.get("code").isJsonPrimitive() ? req.get("code").getAsString() : "";
            SafeDeliveryService.PairTokenResult res = authManager.exchangePairCode(code);
            if (res == null) {
                sendJson(ex, 401, Map.of("ok", false, "error", "invalid_or_expired_code"));
                return;
            }
            sendJson(ex, 200, Map.of(
                    "ok", true,
                    "token", res.bearerToken(),
                    "expiresAt", res.expiresAtMs(),
                    "mcpUrl", getEffectiveMcpUrl()
            ));
        }
    }

    private void handleMcp(HttpExchange ex) throws IOException {
        try (ex) {
            if (rejectOriginOrRateLimit(ex)) return;
            if (!"/mcp".equals(ex.getRequestURI().getPath())) {
                sendJson(ex, 404, Map.of("ok", false, "error", "not_found"));
                return;
            }
            String auth = ex.getRequestHeaders().getFirst("Authorization");
            String rawToken = (auth != null && auth.startsWith("Bearer ")) ? auth.substring(7).trim() : "";
            UUID owner = authManager.verifyBearerToken(rawToken);
            if (owner == null) {
                sendJson(ex, 401, Map.of("ok", false, "error", "unauthorized"));
                return;
            }
            if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) {
                ex.getResponseHeaders().set("Allow", "POST");
                sendJson(ex, 405, Map.of("ok", false, "error", "method_not_allowed"));
                return;
            }
            byte[] raw = readLimitedBody(ex);
            if (raw == null) return;

            JsonObject req;
            try {
                req = JsonParser.parseString(new String(raw, StandardCharsets.UTF_8)).getAsJsonObject();
                if (!"2.0".equals(optStr(req, "jsonrpc", "")) || optStr(req, "method", "").isEmpty()) {
                    sendJson(ex, 400, Map.of("ok", false, "error", "invalid_jsonrpc"));
                    return;
                }
            } catch (RuntimeException badJson) {
                sendJson(ex, 400, Map.of("ok", false, "error", "invalid_jsonrpc"));
                return;
            }

            JsonElement id = req.get("id");
            String method = req.get("method").getAsString();
            if ("notifications/initialized".equals(method) || id == null || id.isJsonNull()) {
                sendEmpty(ex, 202);
                return;
            }

            switch (method) {
                case "initialize" -> sendJson(ex, 200, rpcResult(id, Map.of(
                        "protocolVersion", "2025-03-26",
                        "capabilities", Map.of("tools", Map.of()),
                        "serverInfo", Map.of("name", "qiandeng-cloud-city-mcp", "version", serverVersion)
                )));
                case "tools/list" -> sendJson(ex, 200, rpcResult(id, Map.of("tools", TOOLS)));
                case "tools/call" -> {
                    JsonObject params = req.has("params") && req.get("params").isJsonObject()
                            ? req.getAsJsonObject("params")
                            : new JsonObject();
                    String toolName = optStr(params, "name", "");
                    JsonObject args = params.has("arguments") && params.get("arguments").isJsonObject()
                            ? params.getAsJsonObject("arguments")
                            : new JsonObject();
                    try {
                        Map<String, Object> toolOut = mainRunner.callSync(() -> dispatchTool(owner, toolName, args));
                        sendJson(ex, 200, rpcResult(id, toolOut));
                    } catch (Exception callEx) {
                        sendJson(ex, 200, rpcError(id, -32603, "internal_error: " + callEx.getMessage()));
                    }
                }
                default -> sendJson(ex, 200, rpcError(id, -32601, "Method not found: " + method));
            }
        }
    }

    private Map<String, Object> dispatchTool(UUID owner, String name, JsonObject args) {
        return switch (name) {
            case "hub_status" -> {
                HubStore.PlayerProfile p = store.getProfile(owner);
                if (p == null) yield callToolError("profile_not_loaded");
                Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("player", p.name());
                payload.put("coins", p.coins());
                payload.put("tokens", p.tokens());
                payload.put("dailyEnergy", p.dailyEnergy());
                payload.put("maxEnergy", HubStore.MAX_DAILY_ENERGY);
                payload.put("claimsDone", store.getClaimedCount(owner));
                payload.put("maxClaims", HubStore.MAX_DAILY_CLAIMS);
                payload.put("blessing", p.blessing());
                payload.put("ftueStep", p.ftueStep());
                payload.put("unclaimedInbox", store.countUnclaimedInbox(owner));
                yield callToolOk(payload);
            }
            case "maid_status" -> {
                HubStore.CompanionRecord c = store.getCompanion(owner);
                if (c == null) yield callToolError("companion_not_found");
                Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("name", c.maidName());
                payload.put("bondLevel", c.bondLevel());
                payload.put("bondXp", c.bondXp());
                payload.put("strategy", c.strategy());
                payload.put("elo", c.elo());
                payload.put("revision", c.revision());
                PendingProposal pending = getPendingProposal(owner);
                if (pending != null) {
                    payload.put("pendingProposal", Map.of(
                            "strategy", pending.strategy(),
                            "expectedRevision", pending.expectedRevision(),
                            "healThreshold", pending.healThreshold(),
                            "openerDelayTicks", pending.openerDelayTicks(),
                            "expiresAt", pending.expiresAtMs()
                    ));
                }
                yield callToolOk(payload);
            }
            case "maid_loadout_read" -> {
                HubStore.CompanionRecord c = store.getCompanion(owner);
                if (c == null) yield callToolError("companion_not_found");
                Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("skinId", c.skinId());
                payload.put("strategy", c.strategy());
                payload.put("tactics", JsonParser.parseString(c.tacticsJson()));
                payload.put("loadout", JsonParser.parseString(c.loadoutJson()));
                payload.put("revision", c.revision());
                payload.put("catalog", registry != null ? registry.summaryCounts() : "");
                yield callToolOk(payload);
            }
            case "maid_scout_opponent" -> {
                String filter = optStr(args, "archetype", "");
                List<Map<String, Object>> matched = new ArrayList<>();
                for (Map<String, Object> g : GUARDIANS) {
                    if (filter.isEmpty() || filter.equalsIgnoreCase(String.valueOf(g.get("archetype")))) {
                        matched.add(g);
                    }
                }
                yield callToolOk(Map.of("guardians", matched));
            }
            case "maid_latest_replay" -> {
                HubStore.CompanionRecord c = store.getCompanion(owner);
                int unseen = store.countUnseenDefenderMatches(owner);
                yield callToolOk(Map.of(
                        "elo", c != null ? c.elo() : 1000,
                        "unseenDefenderMatches", unseen,
                        "summary", unseen > 0
                                ? "存在 " + unseen + " 场未读离线守擂战报，可在游戏内斗技场回看。"
                                : "暂无未读守擂战报。"
                ));
            }
            case "maid_propose_strategy" -> {
                String strat = optStr(args, "strategy", "").toUpperCase(Locale.ROOT);
                if (!VALID_STRATEGIES.contains(strat)) {
                    yield callToolError("invalid_strategy: " + strat);
                }
                if (!args.has("expectedRevision") || !args.get("expectedRevision").isJsonPrimitive()) {
                    yield callToolError("expectedRevision is required");
                }
                int expectedRev = args.get("expectedRevision").getAsInt();
                HubStore.CompanionRecord comp = store.getCompanion(owner);
                if (comp == null) yield callToolError("companion_not_found");
                if (comp.revision() != expectedRev) {
                    yield callToolError("revision_conflict: expected " + expectedRev + ", actual " + comp.revision());
                }
                int healThreshold = optInt(args, "healThreshold", 40, 10, 80);
                int openerDelay = optInt(args, "openerDelayTicks", 10, 0, 60);
                JsonObject tac = new JsonObject();
                tac.addProperty("healThreshold", healThreshold);
                tac.addProperty("openerDelayTicks", openerDelay);
                String tacJson = JSON.toJson(tac);

                PendingProposal prop = new PendingProposal(
                        owner, strat, expectedRev, healThreshold, openerDelay, tacJson,
                        System.currentTimeMillis() + PROPOSAL_TTL_MS
                );
                pendingProposals.put(owner, prop);
                if (notifier != null) {
                    notifier.notifyProposal(owner,
                            "✦ N.E.K.O. 提议切换女仆策略 -> " + strat
                                    + " (heal=" + healThreshold + "%, delay=" + openerDelay
                                    + "t)，请点击罗盘女仆页或输入 /hub confirm-proposal 确认生效。");
                }
                yield callToolOk(Map.of(
                        "queued", true,
                        "requiresInGameConfirm", true,
                        "proposedStrategy", strat,
                        "expectedRevision", expectedRev,
                        "expiresInSeconds", PROPOSAL_TTL_MS / 1000L
                ));
            }
            case "strategy_share_code" -> {
                String action = optStr(args, "action", "").toLowerCase(Locale.ROOT);
                if ("create".equals(action)) {
                    HubStore.CompanionRecord comp = store.getCompanion(owner);
                    String strat = comp != null ? comp.strategy() : "GUARD_COUNTER";
                    String weaponId = optStr(args, "weaponId", "t3_greatsword");
                    String runeId = optStr(args, "runeId", "rune_frost_edge");
                    String code = EquipmentEngine.encodeShareCode(store, owner, weaponId, runeId, strat, 40, 10);
                    yield callToolOk(Map.of(
                            "code", code,
                            "weaponId", weaponId,
                            "runeId", runeId,
                            "strategy", strat
                    ));
                }
                if ("inspect".equals(action)) {
                    String code = optStr(args, "code", "");
                    EquipmentEngine.DecodedShareCode decoded = EquipmentEngine.inspectShareCode(store, code, false);
                    if (decoded == null) yield callToolError("share_code_not_found: " + code);
                    yield callToolOk(Map.of(
                            "code", decoded.shareCode(),
                            "weaponId", decoded.weaponId(),
                            "runeId", decoded.runeId(),
                            "strategy", decoded.strategy(),
                            "healThreshold", decoded.healThreshold(),
                            "openerDelayTicks", decoded.openerDelayTicks(),
                            "uses", decoded.uses()
                    ));
                }
                yield callToolError("unknown share code action: " + action);
            }
            default -> callToolError("unknown_tool: " + name);
        };
    }

    private boolean rejectOriginOrRateLimit(HttpExchange ex) throws IOException {
        String origin = ex.getRequestHeaders().getFirst("Origin");
        if (origin != null && !origin.isBlank()) {
            sendJson(ex, 403, Map.of("ok", false, "error", "origin_forbidden"));
            return true;
        }
        String ip = ex.getRemoteAddress() != null && ex.getRemoteAddress().getAddress() != null
                ? ex.getRemoteAddress().getAddress().getHostAddress()
                : "unknown";
        long now = System.currentTimeMillis();
        Deque<Long> bucket = rateBuckets.computeIfAbsent(ip, k -> new ArrayDeque<>());
        synchronized (bucket) {
            while (!bucket.isEmpty() && (now - bucket.peekFirst()) > RATE_WINDOW_MS) {
                bucket.removeFirst();
            }
            if (bucket.size() >= RATE_LIMIT_MAX) {
                sendJson(ex, 429, Map.of("ok", false, "error", "rate_limited"));
                return true;
            }
            bucket.addLast(now);
        }
        return false;
    }

    private byte[] readLimitedBody(HttpExchange ex) throws IOException {
        byte[] raw = ex.getRequestBody().readNBytes(MAX_BODY_BYTES + 1);
        if (raw.length > MAX_BODY_BYTES) {
            sendJson(ex, 413, Map.of("ok", false, "error", "payload_too_large"));
            return null;
        }
        return raw;
    }

    private static Map<String, Object> callToolOk(Map<String, Object> payload) {
        return Map.of(
                "content", List.of(Map.of("type", "text", "text", JSON.toJson(payload))),
                "structuredContent", payload,
                "isError", false
        );
    }

    private static Map<String, Object> callToolError(String message) {
        Map<String, Object> err = Map.of("ok", false, "error", message);
        return Map.of(
                "content", List.of(Map.of("type", "text", "text", JSON.toJson(err))),
                "structuredContent", err,
                "isError", true
        );
    }

    private static Map<String, Object> rpcResult(JsonElement id, Object result) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("jsonrpc", "2.0");
        out.put("id", id);
        out.put("result", result);
        return out;
    }

    private static Map<String, Object> rpcError(JsonElement id, int code, String message) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("jsonrpc", "2.0");
        out.put("id", id);
        out.put("error", Map.of("code", code, "message", message));
        return out;
    }

    private static Map<String, Object> tool(String name, String description, Map<String, Object> schema) {
        return Map.of("name", name, "description", description, "inputSchema", schema);
    }

    private static String optStr(JsonObject obj, String key, String fallback) {
        if (obj == null || !obj.has(key) || !obj.get(key).isJsonPrimitive()) return fallback;
        return obj.get(key).getAsString();
    }

    private static int optInt(JsonObject obj, String key, int defVal, int min, int max) {
        if (obj == null || !obj.has(key) || !obj.get(key).isJsonPrimitive()) return defVal;
        try {
            return Math.max(min, Math.min(max, obj.get(key).getAsInt()));
        } catch (RuntimeException ex) {
            return defVal;
        }
    }

    private static void sendJson(HttpExchange ex, int status, Object body) throws IOException {
        byte[] bytes = JSON.toJson(body).getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static void sendEmpty(HttpExchange ex, int status) throws IOException {
        ex.sendResponseHeaders(status, -1);
    }

    // Standalone end-to-end HTTP loopback test suite
    public static void main(String[] args) throws Exception {
        Path contentPath = Path.of(args.length > 0 ? args[0] : "content.yml");
        ContentRegistry registry = ContentRegistry.loadFromFile(contentPath);
        Path tmp = Files.createTempDirectory("cloud-mcp-http-test");
        HubStore store = new HubStore(tmp.resolve("mcp.db"));
        UUID uid = UUID.randomUUID();
        store.loadOrCreate(uid, "McpTester");

        SafeDeliveryService.PairingAuthManager auth =
                new SafeDeliveryService.PairingAuthManager(store, 300_000L, 30L * 24L * 3600L * 1000L);
        List<String> notices = new ArrayList<>();
        CloudMcpServer mcp = new CloudMcpServer(
                store,
                registry,
                auth,
                Callable::call,
                (u, msg) -> notices.add(msg),
                "127.0.0.1",
                0,
                "",
                "0.8.0"
        );
        try {
            String base = "http://127.0.0.1:" + mcp.getBoundPort();
            HttpClient http = HttpClient.newHttpClient();

            // 1. /health -> 200
            HttpResponse<String> rHealth = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/health")).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            if (rHealth.statusCode() != 200 || !rHealth.body().contains("\"ok\":true")) {
                throw new AssertionError("Health failed: " + rHealth.statusCode() + " " + rHealth.body());
            }

            // 2. Unauth /mcp -> 401
            HttpResponse<String> rUnauth = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/mcp"))
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            if (rUnauth.statusCode() != 401) {
                throw new AssertionError("Expected 401 without token, got " + rUnauth.statusCode());
            }

            // 3. Pair code -> 200, reuse -> 401
            String code = auth.issuePairCode(uid);
            HttpResponse<String> rPair = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/mcp/pair"))
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString("{\"code\":\"" + code + "\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            if (rPair.statusCode() != 200) {
                throw new AssertionError("Pair failed: " + rPair.statusCode() + " " + rPair.body());
            }
            String token = JsonParser.parseString(rPair.body()).getAsJsonObject().get("token").getAsString();

            HttpResponse<String> rReuse = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/mcp/pair"))
                            .header("Content-Type", "application/json")
                            .POST(HttpRequest.BodyPublishers.ofString("{\"code\":\"" + code + "\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            if (rReuse.statusCode() != 401) {
                throw new AssertionError("Expected 401 on reused pair code, got " + rReuse.statusCode());
            }

            // 4. Evil Origin -> 403
            HttpResponse<String> rOrigin = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/mcp"))
                            .header("Origin", "https://evil.example")
                            .header("Authorization", "Bearer " + token)
                            .POST(HttpRequest.BodyPublishers.ofString("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            if (rOrigin.statusCode() != 403) {
                throw new AssertionError("Expected 403 on Origin header, got " + rOrigin.statusCode());
            }

            // 5. initialize + tools/list + tools/call
            JsonObject initResp = postRpc(http, base, token, "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}");
            if (!"2025-03-26".equals(initResp.getAsJsonObject("result").get("protocolVersion").getAsString())) {
                throw new AssertionError("Initialize mismatch: " + initResp);
            }
            JsonObject listResp = postRpc(http, base, token, "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}");
            if (listResp.getAsJsonObject("result").getAsJsonArray("tools").size() != 7) {
                throw new AssertionError("Expected 7 MCP tools: " + listResp);
            }
            JsonObject hubResp = postRpc(http, base, token,
                    "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"hub_status\",\"arguments\":{}}}");
            if (hubResp.getAsJsonObject("result").get("isError").getAsBoolean()) {
                throw new AssertionError("hub_status failed: " + hubResp);
            }
            JsonObject scoutResp = postRpc(http, base, token,
                    "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"maid_scout_opponent\",\"arguments\":{\"archetype\":\"heavy_greatsword\"}}}");
            if (scoutResp.getAsJsonObject("result").getAsJsonObject("structuredContent").getAsJsonArray("guardians").size() != 1) {
                throw new AssertionError("scout filter failed: " + scoutResp);
            }
            JsonObject shareResp = postRpc(http, base, token,
                    "{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"tools/call\",\"params\":{\"name\":\"strategy_share_code\",\"arguments\":{\"action\":\"create\",\"weaponId\":\"t3_spear\",\"runeId\":\"rune_frost_edge\"}}}");
            String createdCode = shareResp.getAsJsonObject("result").getAsJsonObject("structuredContent").get("code").getAsString();
            if (!createdCode.startsWith("QD-")) {
                throw new AssertionError("Share code creation failed: " + shareResp);
            }

            // 6. Propose strategy (must NOT mutate until confirmed)
            JsonObject propResp = postRpc(http, base, token,
                    "{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"maid_propose_strategy\",\"arguments\":{\"strategy\":\"FLANK_BURST\",\"expectedRevision\":1,\"healThreshold\":35,\"openerDelayTicks\":15}}}");
            if (propResp.getAsJsonObject("result").get("isError").getAsBoolean() || notices.size() != 1) {
                throw new AssertionError("Proposal staging failed: " + propResp);
            }
            if (store.getCompanion(uid).revision() != 1 || !"GUARD_COUNTER".equals(store.getCompanion(uid).strategy())) {
                throw new AssertionError("Strategy must NOT mutate before human confirmation");
            }

            // 7. Confirm in-game -> revision 2, stale revision 1 rejected
            if (mcp.confirmPendingProposal(uid) != ProposalConfirmStatus.CONFIRMED) {
                throw new AssertionError("Expected proposal confirmation success");
            }
            if (store.getCompanion(uid).revision() != 2 || !"FLANK_BURST".equals(store.getCompanion(uid).strategy())) {
                throw new AssertionError("Confirmed strategy did not persist to companion_state");
            }
            JsonObject staleResp = postRpc(http, base, token,
                    "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"tools/call\",\"params\":{\"name\":\"maid_propose_strategy\",\"arguments\":{\"strategy\":\"KITE_RANGED\",\"expectedRevision\":1}}}");
            if (!staleResp.getAsJsonObject("result").get("isError").getAsBoolean()) {
                throw new AssertionError("Stale expectedRevision 1 must return tool error: " + staleResp);
            }

            // 8. Token revocation -> 401
            if (auth.revokePlayerTokens(uid) != 1) {
                throw new AssertionError("Expected 1 revoked token");
            }
            HttpResponse<String> rAfterRevoke = http.send(
                    HttpRequest.newBuilder(URI.create(base + "/mcp"))
                            .header("Authorization", "Bearer " + token)
                            .POST(HttpRequest.BodyPublishers.ofString("{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"tools/list\"}"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            if (rAfterRevoke.statusCode() != 401) {
                throw new AssertionError("Expected 401 after revocation, got " + rAfterRevoke.statusCode());
            }
            System.out.println("CLOUD_MCP_HTTP_TESTS_PASSED");
        } finally {
            mcp.close();
            store.flushAndClose();
            Files.walk(tmp).sorted((a, b) -> b.compareTo(a)).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ignored) {}
            });
        }
    }

    private static JsonObject postRpc(HttpClient http, String base, String token, String body) throws Exception {
        HttpResponse<String> resp = http.send(
                HttpRequest.newBuilder(URI.create(base + "/mcp"))
                        .header("Authorization", "Bearer " + token)
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(body))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() != 200) {
            throw new AssertionError("RPC HTTP " + resp.statusCode() + ": " + resp.body());
        }
        return JsonParser.parseString(resp.body()).getAsJsonObject();
    }
}
