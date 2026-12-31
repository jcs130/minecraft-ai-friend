package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import org.bukkit.configuration.ConfigurationSection;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** One receipt stream per owner's adventure slot. The market and life ledgers keep their own runs. */
final class GuildContractRuns {
    private static final String ROOT = "guild-players.";
    private static final int HISTORY_LIMIT = 100;
    private static final Set<String> TERMINAL = Set.of("completed", "cancelled", "expired");
    private static final String UUID_PATTERN = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
    private GuildContractRuns() {}

    private static boolean regular(String id) { return !id.isEmpty() && !id.startsWith("tm_"); }
    private static String active(UUID owner) { return ROOT + owner + ".active."; }
    private static String history(UUID owner) { return ROOT + owner + ".contract-history"; }

    /** Called on load, never from a journal read. A failed save followed by the same restart yields the same ID. */
    static boolean migrate(ConfigurationSection config) {
        ConfigurationSection players = config.getConfigurationSection("guild-players");
        if (players == null) return false;
        boolean changed = false;
        for (String key : players.getKeys(false)) {
            if (!key.matches(UUID_PATTERN)) continue;
            String path = ROOT + key + ".active.";
            String id = config.getString(path + "id", "");
            if (!regular(id) || config.contains(path + "runId")) continue;
            String seed = String.join("|", "legacy-adventure-v1", key, id, config.getString(path + "accepted", ""),
                    Integer.toString(config.getInt(ROOT + key + ".attempts." + id)));
            config.set(path + "runId", UUID.nameUUIDFromBytes(seed.getBytes(StandardCharsets.UTF_8)).toString());
            changed = true;
        }
        return changed;
    }

    static void start(ConfigurationSection config, UUID owner, String id, long acceptedAt) {
        String path = active(owner);
        if (!regular(id) || !id.equals(config.getString(path + "id")) || config.contains(path + "runId"))
            throw new IllegalStateException("Adventure slot has changed");
        config.set(path + "runId", UUID.randomUUID().toString());
        config.set(path + "acceptedAt", acceptedAt);
    }

    static String run(ConfigurationSection config, UUID owner, String id) {
        if (id == null || id.isEmpty()) return "";
        String path = active(owner);
        if (!id.equals(config.getString(path + "id"))) return "";
        String value = config.getString(path + (regular(id) ? "runId" : "market.run"), "");
        return value.matches(UUID_PATTERN) ? value : "";
    }

    static boolean matches(ConfigurationSection config, UUID owner, String id, String run) {
        return run != null && !run.isEmpty() && run.equals(run(config, owner, id));
    }

    /** The caller has already resolved the current goal (including a multi-stage contract). */
    static void partyRequirement(JsonObject out, String id, int floor) {
        boolean allowed = CompanionTrial.permitsCompanion(id);
        out.addProperty("partyRequirement", allowed ? "teammate_or_companion_combat"
                : "pair_teach".equals(id) ? "novice_teammate" : "teammate");
        out.addProperty("companionEligible", allowed);
        out.addProperty("requiredFloor", floor);
    }

    /** A read-only inventory snapshot. Never infer delivery, payment or a reservation from the count. */
    static void describeDonation(JsonObject state, String id, String itemId, int quantity, int progress) {
        if (!state.has("runId") || !state.has("taskKey") || !state.has("activeId") || !state.has("status")
                || !id.equals(state.get("activeId").getAsString())
                || !Set.of("active", "ready_to_submit").contains(state.get("status").getAsString())
                || quantity <= 0 || progress < 0 || progress > quantity) return;
        String run = state.get("runId").getAsString();
        if (!run.matches(UUID_PATTERN) || !("contract:" + id + ":" + run).equals(state.get("taskKey").getAsString())) return;
        JsonObject need = new JsonObject();
        need.addProperty("itemId", itemId);
        need.addProperty("quantity", quantity);
        need.addProperty("progress", progress);
        need.addProperty("remaining", quantity - progress);
        need.addProperty("inventory", "player_storage");
        need.addProperty("plainOnly", true);
        state.add("deliveryRequirement", need);
    }

    static void identify(ConfigurationSection config, UUID owner, String id, JsonObject out) {
        String run = run(config, owner, id);
        if (run.isEmpty()) return;
        out.addProperty("runId", run);
        out.addProperty("taskKey", "contract:" + id + ":" + run);
        long acceptedAt = config.getLong(active(owner) + "acceptedAt");
        if (acceptedAt > 0) out.addProperty("acceptedAt", acceptedAt);
        String proof = config.getString(active(owner) + "partyProof", "");
        if (!proof.isBlank()) {
            out.addProperty("partyProof", proof);
            out.addProperty("trialRoom", config.getString(active(owner) + "trialRoom", ""));
        }
    }

    /** Append inside the same save as clearing the old slot. No inventory changes or synthetic completion. */
    static boolean finish(ConfigurationSection config, UUID owner, String id, String run, String title,
                          String state, int progress, int target, long endedAt) {
        if (!regular(id) || !TERMINAL.contains(state) || !matches(config, owner, id, run)) return false;
        List<Map<?, ?>> history = new ArrayList<>(config.getMapList(history(owner)));
        if (history.stream().anyMatch(row -> run.equals(row.get("runId")))) return false;
        Map<String,Object> receipt = new LinkedHashMap<>();
        receipt.put("id", id);
        receipt.put("title", title);
        receipt.put("runId", run);
        receipt.put("state", state);
        receipt.put("reason", switch (state) {
            case "expired" -> "daily_card_expired";
            case "cancelled" -> "abandoned";
            default -> "contract_delivered";
        });
        receipt.put("rewardStatus", state.equals("completed") ? "settled" : "not_granted");
        for (String key : List.of("partyProof", "trialRoom")) {
            String value = config.getString(active(owner) + key, "");
            if (!value.isBlank()) receipt.put(key, value);
        }
        receipt.put("progress", Math.max(0, progress));
        if (target > 0) receipt.put("target", target);
        long start = config.getLong(active(owner) + "acceptedAt");
        if (start > 0) receipt.put("acceptedAt", start);
        receipt.put("endedAt", endedAt);
        history.add(receipt);
        if (history.size() > HISTORY_LIMIT) history = new ArrayList<>(history.subList(history.size() - HISTORY_LIMIT, history.size()));
        config.set(history(owner), history);
        return true;
    }

    static List<JsonObject> history(ConfigurationSection config, UUID owner) {
        List<JsonObject> rows = new ArrayList<>();
        for (Map<?,?> receipt : config.getMapList(history(owner))) {
            if (!(receipt.get("runId") instanceof String run) || !run.matches(UUID_PATTERN) ||
                    !(receipt.get("id") instanceof String id) || !id.matches("[a-z0-9_]{1,96}") || !regular(id) ||
                    !(receipt.get("state") instanceof String state) || !TERMINAL.contains(state) ||
                    !(receipt.get("endedAt") instanceof Number ended) || ended.longValue() <= 0) continue;
            JsonObject row = new JsonObject();
            for (String key : List.of("id", "title", "runId", "state", "reason", "rewardStatus", "partyProof", "trialRoom"))
                if (receipt.get(key) instanceof String value) row.addProperty(key, value);
            for (String key : List.of("acceptedAt", "endedAt", "progress", "target"))
                if (receipt.get(key) instanceof Number value) row.addProperty(key, value);
            rows.add(row);
        }
        Collections.reverse(rows);
        return List.copyOf(rows);
    }
}
