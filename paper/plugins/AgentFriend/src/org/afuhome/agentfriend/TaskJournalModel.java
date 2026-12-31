package org.afuhome.agentfriend;

import com.google.gson.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Read-only task counts and the existing per-source journal projection. */
final class TaskJournalModel {
    static final int PAGE_SIZE = 7;
    static final int MAX_WIRE_BYTES = 3_900;
    private static final int ROW_BUDGET = 2_360;
    private static final Set<String> FILTERS = Set.of("all", "guild", "skills", "mine", "ready", "available", "history", "story");
    private static final Set<String> OPEN = Set.of("in_progress", "paused", "ready_to_turn_in", "ready_to_claim", "blocked");
    private static final Set<String> CLOSED = Set.of("completed", "expired", "failed", "cancelled");
    private static final Set<String> FIELDS = Set.of("partyRequirement", "companionEligible", "requiredFloor",
            "partyProof", "trialRoom", "progress", "target", "remaining", "stage", "stages",
            "contactState", "interactionCommand", "travelCommand", "destination",
            "floor", "maxFloor", "remainingMobs", "gradeIndex", "gradeName", "fame", "fameTarget",
            "fameRemaining", "certificateCount", "missingProofs", "houseChecks", "missingConditions",
            "available", "canSubmit", "startedAt", "expiresAt", "untimed", "timeLimitSeconds", "acceptedAt",
            "endedAt", "observedAt", "paused", "resumable", "returnPending", "authority", "requiresVerification", "rewardStatus", "linkedTaskKey");
    static String text(JsonObject data, String key, String fallback) {
        JsonElement value = data.get(key);
        return value != null && value.isJsonPrimitive() ? value.getAsString() : fallback;
    }
    static boolean flag(JsonObject data, String key) {
        JsonElement value = data.get(key);
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isBoolean() && value.getAsBoolean();
    }
    static String submitKey(JsonObject row) {
        if (!"contract".equals(text(row,"sourceSystem","")) || text(row,"runId","").isEmpty())
            return row.get("itemId").getAsString();
        String stage = text(row,"stage","");
        return row.get("taskKey").getAsString() + (stage.isEmpty() ? "" : ":stage_" + stage);
    }
    static String command(String value, String fallback) {
        return value != null && value.startsWith("/mycli ") && value.length() <= 200
                && value.chars().noneMatch(Character::isISOControl) ? value : fallback;
    }
    static String state(String raw) {
        return switch (raw) {
            case "submitted", "claimed", "completed", "complete", "won" -> "complete";
            case "ready", "ready_to_submit", "ready_to_claim" -> "ready";
            case "none", "idle" -> "idle";
            case "cancelled", "expired", "failed", "interrupted" -> raw;
            case "unavailable", "unknown" -> "unavailable";
            default -> "active";
        };
    }

    static String trialEnding(JsonObject outcome) {
        if (Set.of("won", "practice_completed").contains(text(outcome, "outcome", ""))) return "completed";
        return switch (text(outcome, "reason", "")) {
            case "reconnect_timeout", "timeout" -> "expired";
            case "party_outside_floor", "player_left" -> "cancelled";
            default -> text(outcome, "outcome", "").equals("failed") ? "failed" : "none";
        };
    }
    private static JsonArray currentPracticeProofs(JsonElement value) {
        // The academy limits an examination to eight distinct proof IDs.
        if (value == null || !value.isJsonArray() || value.getAsJsonArray().size() > 8) return null;
        JsonArray proofs = value.getAsJsonArray();
        for (JsonElement proof : proofs) {
            if (!proof.isJsonPrimitive() || !proof.getAsJsonPrimitive().isString()
                    || !proof.getAsString().matches("[a-z][a-z0-9_]{0,39}")) return null;
        }
        return proofs.deepCopy();
    }
    private static String category(String system, String id, JsonObject source, String raw, String run) {
        if (system.equals("offer")) return raw.equals("available") ? "available" : "reference";
        if (system.equals("story") && source.has("linkedTaskKey")) return "linked";
        if (system.equals("story") && !flag(source, "enrolled")) {
            if (raw.equals("completed")) return "completed";
            return flag(source, "enabled") && raw.equals("not_started") ? "available" : "reference";
        }
        if (system.equals("skill_progress") || system.equals("training") || system.equals("assessment") && run.isEmpty()) return "reference";
        if (system.equals("commission") && !flag(source, "isRunner")) return "reference";
        if (system.equals("native_task") && id.equals("unavailable")) return "source_unavailable";
        if (system.equals("native_task") && id.equals("pending_rewards")) return "reward_uncertain";
        if (system.equals("site_reward")) return "ready_to_claim";
        if (raw.equals("interrupted")) return text(source, "reason", "").endsWith("timeout") ? "expired" : "failed";
        if (Set.of("cancelled", "expired", "failed").contains(raw)) return raw;
        if (state(raw).equals("complete")) return "completed";
        if (raw.equals("paused") || flag(source, "paused") || text(source, "phase", "").equals("paused")) return "paused";
        if (Set.of("unavailable", "unknown").contains(raw)) return "blocked";
        if (raw.equals("ready_to_claim") || system.equals("native_task") && raw.equals("ready")) return "ready_to_claim";
        if (Set.of("ready", "ready_to_submit", "verification_pending").contains(raw)) return "ready_to_turn_in";
        if (Set.of("active", "accepted", "needs_verification", "withdrawn_offer", "sampling").contains(raw)) return "in_progress";
        return "reference";
    }
    static JsonObject item(String group, String system, String id, String title, JsonObject source,
                           String fallbackRead, String submit) {
        if (!Set.of("guild", "skills").contains(group) || !system.matches("[a-z_]{1,32}")
                || !id.matches("[A-Za-z0-9_:.\\-]{1,100}")) throw new IllegalArgumentException("journal_identity");
        JsonObject out = new JsonObject();
        out.addProperty("itemId", system + ":" + id);
        out.addProperty("group", group);
        out.addProperty("sourceSystem", system);
        out.addProperty("sourceId", id);
        out.addProperty("title", title);
        String raw = text(source, "state", text(source, "status", text(source, "lifecycle", "active")));
        boolean interrupted = raw.equals("interrupted");
        if (!interrupted && ((!source.has("examId") && flag(source, "graduated")) || flag(source, "done"))) raw = "completed";
        if (!interrupted && flag(source, "ready") && !Set.of("submitted", "completed", "claimed", "cancelled", "expired", "failed", "unavailable", "unknown").contains(raw)) raw = "ready";
        if (source.has("available") && !flag(source, "available")) raw = "unavailable";
        out.addProperty("state", state(raw));
        out.addProperty("sourceState", raw);
        out.addProperty("phase", text(source, "phase", raw));
        out.addProperty("reason", text(source, "reason", "observed"));
        out.addProperty("readOnly", true);
        out.addProperty("nextAction", text(source, "nextAction", text(source, "instruction", text(source, "meaning", "查看本人当前条件和下一步"))));
        out.addProperty("nextCommand", command(text(source, "nextCommand", fallbackRead), fallbackRead));
        out.addProperty("detailsCommand", fallbackRead);
        String run = text(source, "runId", text(source, "run", ""));
        if (!run.isEmpty()) out.addProperty("runId", run);
        String journalState = category(system, id, source, raw, run);
        out.addProperty("journalState", journalState);
        String family = switch (system) {
            case "site_reward", "dungeon_history" -> "dungeon";
            case "contract_history" -> "contract";
            default -> system;
        };
        out.addProperty("taskKey", family + ":" + id + (run.isEmpty() ? "" : ":" + run));
        if (system.equals("offer") && journalState.equals("available")) {
            String accept = command(text(source, "acceptCommand", ""), "");
            if (!accept.isEmpty()) out.addProperty("acceptCommand", accept);
        }
        for (String field : FIELDS) if (source.has(field)) out.add(field, source.get(field).deepCopy());
        if (system.equals("contract") && !run.isEmpty() && id.equals(text(source, "activeId", ""))
                && Set.of("in_progress", "ready_to_turn_in").contains(journalState)
                && out.get("taskKey").getAsString().equals(text(source, "taskKey", ""))
                && source.get("deliveryRequirement") instanceof JsonObject need)
            out.add("deliveryRequirement", need.deepCopy());
        if (!interrupted && !submit.isEmpty() && (!source.has("canSubmit") || flag(source,"canSubmit"))
                && !Set.of("complete", "cancelled", "expired", "failed", "unavailable", "idle").contains(out.get("state").getAsString())) {
            String command = command(submit, fallbackRead);
            String journalCommand = "/mycli journal submit " + submitKey(out);
            if (system.equals("contract") && !run.isEmpty()) {
                command = journalCommand;
                if ("/mycli guild claim".equals(out.get("nextCommand").getAsString()))
                    out.addProperty("nextCommand", journalCommand);
            }
            out.addProperty("submitCommand", command);
            out.addProperty("journalSubmitCommand", journalCommand);
        }
        if (interrupted) out.addProperty("canSubmit", false);
        if (system.equals("assessment")) {
            JsonArray proofs = currentPracticeProofs(source.get("currentPracticeProofs"));
            if (proofs != null) out.add("currentPracticeProofs", proofs);
        }
        return out;
    }
    static List<JsonObject> unique(List<JsonObject> rows) {
        Map<String, JsonObject> result = new LinkedHashMap<>();
        for (JsonObject row : rows) result.putIfAbsent(row.get("itemId").getAsString(), row.deepCopy());
        return List.copyOf(result.values());
    }
    static boolean ready(JsonObject row) {
        return Set.of("ready_to_claim", "ready_to_turn_in").contains(text(row, "journalState", ""));
    }
    private static List<JsonObject> tasks(List<JsonObject> rows) {
        Map<String, JsonObject> result = new LinkedHashMap<>();
        for (JsonObject row : rows) {
            String key = text(row, "taskKey", text(row, "itemId", ""));
            JsonObject existing = result.get(key);
            if (existing == null || ready(row) && !ready(existing)) result.put(key, row);
        }
        return List.copyOf(result.values());
    }
    private static JsonObject counts(List<JsonObject> rows) {
        Map<String, Integer> found = new HashMap<>();
        for (JsonObject task : rows) found.merge(text(task, "journalState", "reference"), 1, Integer::sum);
        JsonObject out = new JsonObject();
        out.addProperty("accepted", OPEN.stream().mapToInt(key -> found.getOrDefault(key, 0)).sum());
        out.addProperty("closed", CLOSED.stream().mapToInt(key -> found.getOrDefault(key, 0)).sum());
        for (String key : List.of("in_progress", "paused", "ready_to_turn_in", "ready_to_claim", "blocked", "completed",
                "expired", "failed", "cancelled", "available", "reward_uncertain")) out.addProperty(key, found.getOrDefault(key, 0));
        out.addProperty("sourcesPending", found.getOrDefault("source_unavailable", 0));
        return out;
    }
    private static boolean matches(JsonObject row, String filter) {
        String journalState = text(row, "journalState", "reference");
        return switch (filter) {
            case "mine" -> OPEN.contains(journalState) || journalState.equals("source_unavailable") || journalState.equals("reward_uncertain");
            case "ready" -> ready(row);
            case "available" -> journalState.equals("available");
            case "history" -> CLOSED.contains(journalState);
            case "story" -> text(row, "sourceSystem", "").equals("story");
            default -> filter.equals("all") || text(row, "group", "").equals(filter);
        };
    }
    static int wireBytes(String text) { return text.getBytes(StandardCharsets.UTF_8).length; }

    private static JsonObject boundedRow(JsonObject row) {
        if (wireBytes(row.toString()) <= ROW_BUDGET) return row;
        JsonObject shortRow = new JsonObject();
        shortRow.addProperty("detailsOmitted", true);
        for (String field : List.of("itemId", "taskKey", "group", "sourceSystem", "sourceId", "runId", "title", "state",
                "sourceState", "journalState", "phase", "progress", "target", "deliveryRequirement",
                "partyRequirement", "companionEligible", "requiredFloor", "partyProof", "trialRoom", "expiresAt", "untimed", "timeLimitSeconds", "acceptedAt", "detailsCommand",
                "nextCommand", "contactState", "interactionCommand", "travelCommand", "destination", "nextAction",
                "acceptCommand", "journalSubmitCommand", "stage", "stages", "id", "kind", "parentId", "requires", "linkedTaskKey")) {
            JsonElement value = row.get(field);
            if (field.equals("target") && row.has("contactState") && value!=null && value.isJsonObject()) {
                var dest=new JsonObject();
                var original=value.getAsJsonObject();
                for (String k : List.of("id","world","worldKey","x","y","z","talkRange","nearby","positionSource","distance"))
                    if (original.has(k)) dest.add(k,original.get(k).deepCopy());
                value=dest;
            }
            if (value == null || wireBytes(value.toString()) > 225) continue;
            shortRow.add(field, value.deepCopy());
            if (wireBytes(shortRow.toString()) > ROW_BUDGET - 10) shortRow.remove(field);
        }
        return shortRow;
    }

    private static List<JsonArray> pages(List<JsonObject> rows) {
        List<JsonArray> pages = new ArrayList<>();
        JsonArray current = new JsonArray();
        pages.add(current);
        int bytes = 2;
        for (JsonObject row : rows) {
            JsonObject bounded = boundedRow(row);
            int size = wireBytes(bounded.toString()) + 1;
            if (!current.isEmpty() && (current.size() == PAGE_SIZE || bytes + size > ROW_BUDGET)) {
                current = new JsonArray();
                pages.add(current);
                bytes = 2;
            }
            current.add(bounded.deepCopy());
            bytes += size;
        }
        return pages;
    }

    static JsonObject treePage(JsonObject tree, JsonObject header, int page) {
        List<JsonObject> nodes = new ArrayList<>();
        for (JsonElement node : tree.getAsJsonArray("nodes")) if (node.isJsonObject()) nodes.add(node.getAsJsonObject());
        List<JsonArray> pages = pages(nodes);
        if (page < 1 || page > pages.size()) throw new IllegalArgumentException("journal_page");
        JsonObject summary = new JsonObject();
        for (String field : List.of("id", "sourceSystem", "state", "tracking", "enrolled", "progress", "target", "nextCommand")) {
            JsonElement val = tree.get(field);
            if (val != null && wireBytes(val.toString()) <= 190) summary.add(field, val.deepCopy());
        }
        summary.add("nodes", pages.get(page - 1));
        header.addProperty("page", page);
        header.addProperty("pages", pages.size());
        header.addProperty("total", nodes.size());
        header.add("items", new JsonArray());
        header.add("tree", summary);
        header.addProperty("refreshCommand", "/mycli journal story " + page + " --json");
        if (page < pages.size()) header.addProperty("nextCommand", "/mycli journal story " + (page + 1) + " --json");
        else header.remove("nextCommand");
        return header;
    }

    static boolean marketKey(String id, String run) {
        return id.matches("tm_[a-z0-9_]{1,60}") && run.matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    }

    /** A projection of one original personal history row, never an acknowledgement of a new claim. */
    static JsonObject receipt(UUID subject, String id, String run, List<JsonObject> history, boolean uncertain) {
        if (!marketKey(id, run)) throw new IllegalArgumentException("market_receipt_identity");
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1);
        out.addProperty("type", "MC_JOURNAL_RECEIPT");
        out.addProperty("subjectUuid", subject.toString());
        out.addProperty("scope", "self");
        out.addProperty("contractId", id);
        out.addProperty("runId", run);
        out.addProperty("taskKey", "contract:" + id + ":" + run);
        out.addProperty("readOnly", true);
        out.addProperty("historical", true);
        out.addProperty("storageUncertain", uncertain);
        out.addProperty("state", "unknown");
        if (uncertain) return out;
        JsonObject hit = null;
        for (JsonObject row : history) {
            if (!run.equals(text(row, "runId", ""))) continue;
            if (hit != null || !id.equals(text(row, "id", ""))) return out;
            hit = row;
        }
        if (hit != null && Set.of("completed", "cancelled").contains(text(hit, "state", ""))
                && hit.has("endedAt") && hit.get("endedAt").getAsLong() > 0) {
            out.add("state", hit.get("state"));
            out.add("endedAt", hit.get("endedAt"));
        }
        return out;
    }

    static JsonObject page(List<JsonObject> rows, String filter, int page) {
        if (!FILTERS.contains(filter)) throw new IllegalArgumentException("journal_group");
        List<JsonObject> owned = tasks(unique(rows));
        boolean oldFilter = Set.of("all", "guild", "skills").contains(filter);
        List<JsonObject> selected = (oldFilter ? unique(rows) : owned).stream()
                .filter(row -> !oldFilter || !Set.of("offer", "contract_history", "dungeon_history").contains(text(row, "sourceSystem", "")))
                .filter(row -> matches(row, filter)).toList();
        List<JsonArray> pages = pages(selected);
        if (page < 1 || page > pages.size()) throw new IllegalArgumentException("journal_page");
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1); out.addProperty("type", "journal");
        out.addProperty("readOnly", true); out.addProperty("filter", filter);
        out.addProperty("page", page); out.addProperty("pages", pages.size());
        out.addProperty("pageSize", PAGE_SIZE); out.addProperty("total", selected.size());
        out.add("counts", counts(owned));
        out.add("items", pages.get(page - 1));
        JsonArray groups = new JsonArray(); groups.add("guild"); groups.add("skills"); out.add("groups", groups);
        out.addProperty("refreshCommand", "/mycli journal " + filter + " " + page);
        if (page < pages.size()) out.addProperty("nextCommand", "/mycli journal " + filter + " " + (page + 1));
        out.addProperty("autoContinue", false);
        return out;
    }
}
